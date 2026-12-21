import type { SceneImage } from './scene-backup.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { PersistentTransport } from './persistent-transport.js'
export type Field = { parameter: number; width: number }
export type ObjectPlan = { name: string; fields: readonly Field[] }
const abortError = () => new Error('protected read cancelled')
const START_GAP_MS = 35000
type State = { lastStart: number; fault?: string; idleRecoveryAt?: number; lastAutoRecovery?: number }
export const AUTO_RECOVERY_REPEAT_MS = 300000
export function recoverableIdleFault(s: State): boolean {
	const at = s.idleRecoveryAt
	return (
		s.fault === 'DEV189 unexpected TCP FIN' &&
		typeof at === 'number' &&
		Number.isFinite(at) &&
		at > 0 &&
		at <= Date.now() &&
		(!s.lastAutoRecovery || at - s.lastAutoRecovery >= AUTO_RECOVERY_REPEAT_MS)
	)
}

// Each Companion instance owns its sessions. Reconnecting does not reset a host's safety gates.
export class MixerSession {
	state: State = { lastStart: 0 }
	owner?: PersistentTransport
	busy = false
	pending?: { destination: number; backupId: string; expected: string }
	readonly backups = new Map<number, { id: string; image: SceneImage | null; fingerprint: string | null }>()
	constructor(readonly address: string) {}
}
export function protectedState(host: MixerSession): State {
	return { ...host.state }
}
export function suspendHost(host: MixerSession, reason: string, eligibleIdleFin = false): void {
	const state = host.state,
		now = Date.now()
	const eligible =
		eligibleIdleFin &&
		reason === 'DEV189 unexpected TCP FIN' &&
		!state.fault &&
		(!state.lastAutoRecovery || now - state.lastAutoRecovery >= AUTO_RECOVERY_REPEAT_MS)
	// A second fault or unsafe operation removes the eligibility. Keep any pre-existing hard latch.
	const fault = eligibleIdleFin && state.fault && !recoverableIdleFault(state) ? state.fault : reason
	host.state = {
		lastStart: state.lastStart,
		fault,
		lastAutoRecovery: state.lastAutoRecovery,
		...(eligible ? { idleRecoveryAt: now } : {}),
	}
	const owner = host.owner
	if (owner) void owner.close(false).catch(() => {})
}
export function clearProtectedFault(
	host: MixerSession,
	expected: string,
	valid: () => boolean,
	automaticIdleAt?: number,
): void {
	if (host.busy || host.pending) throw new Error('Recovery blocked by active connection or unresolved scene write')
	const state = host.state
	if (
		!valid() ||
		!state.fault ||
		state.fault !== expected ||
		(automaticIdleAt !== undefined && (!recoverableIdleFault(state) || state.idleRecoveryAt !== automaticIdleAt))
	)
		throw new Error('Recovery state changed; no changes made')
	host.state = {
		lastStart: Math.max(Date.now(), state.lastStart),
		lastAutoRecovery: automaticIdleAt === undefined ? state.lastAutoRecovery : Date.now(),
	}
}
export function protectionDelay(host: MixerSession): number {
	const s = protectedState(host)
	if (s.fault) throw new Error('AH-Net protection latched: ' + s.fault)
	if (host.owner?.active) return 0
	return Math.max(0, s.lastStart + START_GAP_MS + 100 - Date.now())
}
function check(signal: AbortSignal, valid: () => boolean) {
	if (signal.aborted || !valid()) throw abortError()
}
async function acquire(
	host: MixerSession,
	signal: AbortSignal,
	valid: () => boolean,

	log: (m: string) => void,
) {
	for (;;) {
		check(signal, valid)

		if (host.busy) throw new Error('AH-Net connection already active')
		const state = host.state
		if (state.fault) throw new Error('AH-Net protection latched: ' + state.fault)
		const delay = state.lastStart + START_GAP_MS + 100 - Date.now()
		if (delay <= 0) {
			host.busy = true
			host.state = { ...state, lastStart: Date.now() }
			return () => {
				host.busy = false
			}
		}
		log('COOLDOWN ' + delay + 'ms')
		await sleep(delay, undefined, { signal })
	}
}
export function attachPersistent(
	host: MixerSession,
	log: (m: string) => void,
	onFault: (reason: string) => void,
	onUpdate: (name: string, p: number, value: Buffer, at: number, changed: boolean) => void,
	allowIdleFin?: () => boolean,
): PersistentTransport {
	if (host.owner) throw new Error('Another persistent GLD owner is already registered')

	let acquired = false
	const engine = new PersistentTransport(host.address, {
		log,
		acquire: async (signal) => {
			const release = await acquire(host, signal, () => !signal.aborted, log)
			acquired = true
			return release
		},
		fault: (reason, idle) => {
			let eligible = false
			try {
				eligible = reason === 'unexpected TCP FIN' && idle && allowIdleFin?.() === true
			} catch {
				/* conservative hard latch */
			}
			try {
				suspendHost(host, 'DEV189 ' + reason, eligible)
			} finally {
				onFault(reason)
			}
		},
		closed: (clean) => {
			if (!acquired) return
			host.state = { ...host.state, lastStart: Date.now() }
			log('DEV189 disconnect ' + (clean ? 'graceful' : 'unconfirmed') + '; cooldown applies only to new connections')
		},
		update: onUpdate,
	})
	host.owner = engine
	return engine
}
export async function detachPersistent(host: MixerSession, owner: PersistentTransport): Promise<void> {
	if (host.owner !== owner) return
	try {
		await owner.close()
	} finally {
		if (host.owner === owner) host.owner = undefined
	}
}
export const persistentHealthy = (host: MixerSession): boolean => !!host.owner?.healthy
export function persistentCoverage(host: MixerSession): number {
	return host.owner?.coverage ?? 0
}
export function persistentObservation(
	host: MixerSession,
	name: string,
	p: number,
): { value: Buffer<ArrayBuffer>; at: number } | undefined {
	return host.owner?.observation(name, p)
}
export function protectedReader(
	host: MixerSession,

	confirmIndependent = false,
): {
	close(): void
	readMany(
		objects: readonly ObjectPlan[],
		valid: () => boolean,
		progress: (done: number, total: number) => void,
		onField?: (name: string, parameter: number, value: Buffer, requestedAt: number) => void,
	): Promise<{ values: Map<string, Map<number, Buffer<ArrayBufferLike>>> }>
} {
	const persistent = host.owner
	if (persistent) {
		let closed = false,
			busy = false
		return {
			close() {
				closed = true
			},
			async readMany(
				objects: readonly ObjectPlan[],
				valid: () => boolean,
				progress: (done: number, total: number) => void,
				onField?: (name: string, parameter: number, value: Buffer, requestedAt: number) => void,
			) {
				if (closed || busy) throw new Error('persistent read handle closed or busy')
				busy = true
				try {
					return await persistent.readMany(objects, () => !closed && valid(), progress, onField, confirmIndependent)
				} finally {
					busy = false
				}
			},
		}
	}

	throw new Error('AH-Net connection unavailable')
}
export function protectedSceneReader(host: MixerSession): {
	close(): void
	read: (scene: number, valid: () => boolean) => Promise<SceneImage | null>
} {
	const persistent = host.owner
	if (persistent) {
		let closed = false,
			used = false
		return {
			close() {
				closed = true
			},
			read: async (scene: number, valid: () => boolean) => {
				if (closed || used) return Promise.reject(new Error('scene reader closed or already used'))
				used = true
				return persistent.scene(scene, () => !closed && valid())
			},
		}
	}
	throw new Error('AH-Net connection unavailable')
}
export function protectedSceneWriter(host: MixerSession): {
	close(): void
	write: (
		scene: number,
		valid: () => boolean,
		prepare: (original: SceneImage | null) => SceneImage | undefined,
	) => Promise<SceneImage | null>
} {
	const persistent = host.owner
	if (persistent) {
		let closed = false,
			used = false
		return {
			close() {
				closed = true
			},
			write: async (
				scene: number,
				valid: () => boolean,
				prepare: (original: SceneImage | null) => SceneImage | undefined,
			) => {
				if (closed || used) return Promise.reject(new Error('scene writer closed or already used'))
				used = true
				return persistent.scene(scene, () => !closed && valid(), prepare)
			},
		}
	}
	throw new Error('AH-Net connection unavailable')
}
