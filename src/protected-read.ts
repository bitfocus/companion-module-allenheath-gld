import net, { type Socket } from 'node:net'
import { randomBytes, createHash } from 'node:crypto'
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
	openSync,
	closeSync,
	unlinkSync,
	renameSync,
	statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { makeMuteStateReadRequest } from './ahnet.js'
import { fullSnapshotReadAllowed } from './full-snapshot.js'
import { validateImage, type SceneImage } from './scene-backup.js'
import { PersistentTransport } from './persistent-transport.js'
export type Field = { parameter: number; width: number }
export type ObjectPlan = { name: string; fields: readonly Field[] }
type Timing = { settle: number; spacing: number; observe: number; timeout: number; fin: number; ahPort: number }
const abortError = () => new Error('protected read cancelled')
export const PRODUCTION_LIMITS = Object.freeze({
	spacing: 100,
	sessionMs: 18500,
	fin: 1500,
	startGap: 35000,
	timeout: 2500,
	batchSize: 70,
	port: 51321,
})
export type Limits = {
	spacing: number
	sessionMs: number
	fin: number
	startGap: number
	timeout: number
	batchSize: number
	port: number
}
// Explicit Store only: sequential requests, paced at 20ms, bounded session age.
// No high-speed pipeline, parallel sockets, or automatic retry. Normal reads unchanged.
// One outstanding request. This shortens normal 132-field reads and can include
// channel names in the same session. 35s start gap and 20s total cap unchanged.
export const MIXER_LIMITS: Limits = Object.freeze({ ...PRODUCTION_LIMITS, spacing: 50, batchSize: 196 })
export const STORE_LIMITS: Limits = Object.freeze({ ...PRODUCTION_LIMITS, spacing: 20, batchSize: 300 })
// Protected mixer reads and explicitly authorized scene transfers use this transport. No legacy socket fallback.
class Link {
	private buf = Buffer.alloc(0)
	private fault?: Error
	private closed = false
	private local = false
	private wake?: () => void
	private closeJob?: Promise<void>
	private count = 0
	forcedClose = false
	readonly socket: Socket = new net.Socket()
	private closedPromise: Promise<void>
	constructor(
		private label: string,
		private signal: AbortSignal,
		private log: (m: string) => void,
		private timing: Timing,
		private bufferReads: boolean,
		private onUnexpected: (reason: string) => void,
		private maxPayload = 2048,
		private maxBuffer = 65536,
	) {
		const s = this.socket
		this.closedPromise = new Promise((resolve) => s.once('close', () => resolve()))
		s.on('data', (chunk: Buffer) => {
			if (this.count++ < 400)
				this.log(
					`${this.label} RX bytes=${chunk.length} hex=${chunk.subarray(0, 1024).toString('hex')}${chunk.length > 1024 ? ' truncated' : ''}`,
				)
			if (this.bufferReads && !this.local) {
				this.buf = Buffer.concat([this.buf, chunk])
				if (this.buf.length > this.maxBuffer) {
					this.fault = new Error('RX buffer limit')
					this.onUnexpected(`${this.label}: RX buffer limit`)
					s.destroy()
				}
			}
			this.wake?.()
		})
		s.on('error', (e) => {
			this.fault = e
			this.log(`${this.label} ERROR ${e.message}`)
			this.wake?.()
			if (!this.local) this.onUnexpected(`${this.label}: ${e.message}`)
		})
		s.on('end', () => {
			this.log(`${this.label} PEER_FIN local=${this.local}`)
			if (!this.local) this.onUnexpected(`${this.label}: unexpected peer FIN`)
		})
		s.on('close', (hadError) => {
			this.closed = true
			this.log(`${this.label} CLOSE local=${this.local} error=${hadError}`)
			this.wake?.()
			if (!this.local) this.onUnexpected(`${this.label}: unexpected socket close`)
		})
		this.signal.addEventListener('abort', this.abort, { once: true })
	}
	private abort = () => {
		this.wake?.()
		void this.close()
	}
	async connect(host: string, port: number) {
		if (this.signal.aborted) throw abortError()
		this.log(`${this.label} CONNECT_START ${host}:${port}`)
		await new Promise<void>((resolve, reject) => {
			const s = this.socket
			const done = (err?: Error) => {
				clearTimeout(timer)
				s.off('connect', connected)
				s.off('error', failed)
				s.off('close', closed)
				this.signal.removeEventListener('abort', cancel)
				if (err) reject(err)
				else resolve()
			}
			const connected = () => done()
			const failed = (e: Error) => done(e)
			const closed = () => done(new Error('closed during connect'))
			const cancel = () => done(abortError())
			const timer = setTimeout(() => done(new Error('connect timeout')), this.timing.timeout)
			s.once('connect', connected)
			s.once('error', failed)
			s.once('close', closed)
			this.signal.addEventListener('abort', cancel, { once: true })
			s.connect(port, host)
		})
		this.socket.setNoDelay(true)
		this.log(
			`${this.label} CONNECTED local=${this.socket.localAddress}:${this.socket.localPort} remote=${this.socket.remoteAddress}:${this.socket.remotePort} localPort=${this.socket.localPort}`,
		)
	}
	send(b: Buffer) {
		if (this.signal.aborted || this.local || this.closed || this.fault) throw this.fault ?? abortError()
		this.log(`${this.label} TX bytes=${b.length} hex=${b.toString('hex')}`)
		this.socket.write(b)
	}
	async bytes(n: number, deadline: number): Promise<Buffer> {
		while (this.buf.length < n) {
			if (this.signal.aborted || this.local) throw abortError()
			if (this.fault || this.closed) throw this.fault ?? new Error('socket closed')
			const ms = deadline - Date.now()
			if (ms <= 0) throw new Error('response timeout')
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					this.wake = undefined
					resolve()
				}, ms)
				this.wake = () => {
					clearTimeout(timer)
					this.wake = undefined
					resolve()
				}
			})
		}
		if (this.signal.aborted || this.local) throw abortError()
		const b = this.buf.subarray(0, n)
		this.buf = this.buf.subarray(n)
		return b
	}
	async frame(deadline: number) {
		const h = await this.bytes(11, deadline)
		const len = h.readUInt16BE(9)
		if (h[0] !== 240 || h[1] !== 0 || h[2] === 0 || len > this.maxPayload)
			throw new Error('unexpected AH-Net header ' + h.toString('hex'))
		const tail = await this.bytes(len + 1, deadline)
		if (tail[len] !== 247) throw new Error('invalid frame terminator')
		return Buffer.concat([h, tail])
	}
	async close(): Promise<void> {
		if (this.closeJob) return this.closeJob
		this.local = true
		this.wake?.()
		this.signal.removeEventListener('abort', this.abort)
		this.closeJob = (async () => {
			if (this.closed) return
			this.log(`${this.label} LOCAL_FIN`)
			if (this.socket.connecting || !this.socket.remoteAddress || !this.socket.writable) {
				this.socket.destroy()
			} else {
				this.socket.end()
			}
			let timer: ReturnType<typeof setTimeout> | undefined
			await Promise.race([
				this.closedPromise,
				new Promise<void>((r) => {
					timer = setTimeout(r, this.timing.fin)
				}),
			])
			if (timer) clearTimeout(timer)
			if (!this.closed) {
				this.forcedClose = true
				this.log(`${this.label} FIN_TIMEOUT forced close`)
				this.socket.destroy()
				await this.closedPromise
			}
		})()
		return this.closeJob
	}
}

export function legacyAhnetDisabled(): never {
	throw new Error('DEV182 legacy AH-Net transport unavailable; use protected readback')
}
const dir = () => join(homedir(), '.gld80-diagnostics', 'DEV182')
const paths = (host: string) => {
	const key = createHash('sha256').update(host.trim().toLowerCase()).digest('hex').slice(0, 16)
	const folder = dir()
	return { folder, state: join(folder, key + '.json'), lock: join(folder, key + '.lock') }
}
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
function load(path: string): State {
	try {
		const s = JSON.parse(readFileSync(path, 'utf8'))
		if (
			!Number.isFinite(s.lastStart) ||
			s.lastStart < 0 ||
			(s.fault !== undefined && typeof s.fault !== 'string') ||
			(s.idleRecoveryAt !== undefined && (!Number.isFinite(s.idleRecoveryAt) || s.idleRecoveryAt <= 0)) ||
			(s.lastAutoRecovery !== undefined && (!Number.isFinite(s.lastAutoRecovery) || s.lastAutoRecovery <= 0))
		)
			throw new Error('invalid state')
		return s
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { lastStart: 0 }
		throw e
	}
}
function save(path: string, s: State) {
	const temp = path + '.' + randomBytes(6).toString('hex') + '.tmp'
	writeFileSync(temp, JSON.stringify(s), { mode: 0o600, flag: 'wx' })
	renameSync(temp, path)
}
export function protectedState(host: string): State {
	return load(paths(host).state)
}
export function suspendHost(host: string, reason: string, eligibleIdleFin = false): void {
	const p = paths(host)
	mkdirSync(p.folder, { recursive: true, mode: 0o700 })
	const state = load(p.state),
		now = Date.now()
	const eligible =
		eligibleIdleFin &&
		reason === 'DEV189 unexpected TCP FIN' &&
		!state.fault &&
		(!state.lastAutoRecovery || now - state.lastAutoRecovery >= AUTO_RECOVERY_REPEAT_MS)
	// A second fault or unsafe operation removes the eligibility. Keep any pre-existing hard latch.
	const fault = eligibleIdleFin && state.fault && !recoverableIdleFault(state) ? state.fault : reason
	save(p.state, {
		lastStart: state.lastStart,
		fault,
		lastAutoRecovery: state.lastAutoRecovery,
		...(eligible ? { idleRecoveryAt: now } : {}),
	})
	const owner = persistentOwners.get(host)
	if (owner) void owner.close(false).catch(() => {})
}
export function clearProtectedFault(
	host: string,
	expected: string,
	valid: () => boolean,
	automaticIdleAt?: number,
): void {
	const p = paths(host)
	mkdirSync(p.folder, { recursive: true, mode: 0o700 })
	const fd = openSync(p.lock, 'wx', 0o600)
	closeSync(fd)
	try {
		const state = load(p.state)
		if (
			!valid() ||
			!state.fault ||
			state.fault !== expected ||
			(automaticIdleAt !== undefined && (!recoverableIdleFault(state) || state.idleRecoveryAt !== automaticIdleAt))
		)
			throw new Error('Recovery state changed; no changes made')
		save(p.state, {
			lastStart: Math.max(Date.now(), state.lastStart),
			lastAutoRecovery: automaticIdleAt === undefined ? state.lastAutoRecovery : Date.now(),
		})
	} finally {
		unlinkSync(p.lock)
	}
}
export function protectionDelay(host: string): number {
	const s = protectedState(host)
	if (s.fault) throw new Error('AH-Net protection latched: ' + s.fault)
	if (persistentOwners.get(host)?.active) return 0
	return Math.max(0, s.lastStart + PRODUCTION_LIMITS.startGap + 100 - Date.now())
}
function packetLogger(host: string, log: (m: string) => void) {
	let count = 0
	const p = paths(host)
	let file: string | undefined
	try {
		mkdirSync(p.folder, { recursive: true, mode: 0o700 })
		file = join(p.folder, 'traffic.log')
		if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 2_000_000) {
			renameSync(file, file + '.previous')
		}
	} catch (e) {
		log('DEV182 diagnostic file unavailable: ' + String(e))
	}
	return (m: string) => {
		const line = `${new Date().toISOString()} DEV182 ${host} ${m}`
		log(line)
		if (file && count++ < 4000) {
			try {
				appendFileSync(file, line + '\n', { mode: 0o600 })
			} catch (e) {
				file = undefined
				log('DEV182 diagnostic file unavailable: ' + String(e))
			}
		}
	}
}
function check(signal: AbortSignal, valid: () => boolean) {
	if (signal.aborted || !valid()) throw abortError()
}
// A per-host exclusive file lock covers the actual TCP lifetime, including FIN.
// An unclean process exit leaves the lock in place; no automatic unsafe takeover.
async function acquire(
	host: string,
	signal: AbortSignal,
	valid: () => boolean,
	limits: Limits,
	log: (m: string) => void,
) {
	const p = paths(host)
	mkdirSync(p.folder, { recursive: true, mode: 0o700 })
	for (;;) {
		check(signal, valid)
		let fd: number
		try {
			fd = openSync(p.lock, 'wx', 0o600)
		} catch (e) {
			throw new Error('AH-Net session lock exists; stop other instances or inspect stale lock: ' + String(e), {
				cause: e,
			})
		}
		closeSync(fd)
		let retain = false
		try {
			const state = load(p.state)
			if (state.fault) throw new Error('AH-Net protection latched: ' + state.fault)
			const delay = Math.max(0, state.lastStart + limits.startGap + 100 - Date.now())
			if (delay) {
				log('COOLDOWN ' + delay + 'ms')
			} else {
				save(p.state, { ...state, lastStart: Date.now() })
				retain = true
				return () => unlinkSync(p.lock)
			}
		} finally {
			if (!retain) unlinkSync(p.lock)
		}
		const wait = Math.max(1, load(p.state).lastStart + limits.startGap + 100 - Date.now())
		await sleep(wait, undefined, { signal })
	}
}
// One persistent owner per Companion instance/host. The legacy bounded transport
// remains available to offline regression fixtures only; a registered owner never
// falls back, even after a fault. The same durable lock protects all AH-Net traffic.
const persistentOwners = new Map<string, PersistentTransport>()
export function attachPersistent(
	host: string,
	logger: (m: string) => void,
	onFault: (reason: string) => void,
	onUpdate: (name: string, p: number, value: Buffer, at: number, changed: boolean) => void,
	allowIdleFin?: () => boolean,
): PersistentTransport {
	if (persistentOwners.has(host)) throw new Error('Another persistent GLD owner is already registered')
	const log = packetLogger(host, logger)
	let acquired = false
	const engine = new PersistentTransport(host, {
		log,
		acquire: async (signal) => {
			const release = await acquire(host, signal, () => !signal.aborted, PRODUCTION_LIMITS, log)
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
			const p = paths(host),
				state = load(p.state)
			save(p.state, { ...state, lastStart: Date.now() })
			log('DEV189 disconnect ' + (clean ? 'graceful' : 'unconfirmed') + '; cooldown applies only to new connections')
		},
		update: onUpdate,
	})
	persistentOwners.set(host, engine)
	return engine
}
export async function detachPersistent(host: string, owner: PersistentTransport): Promise<void> {
	if (persistentOwners.get(host) !== owner) return
	try {
		await owner.close()
	} finally {
		if (persistentOwners.get(host) === owner) persistentOwners.delete(host)
	}
}
export const persistentHealthy = (host: string): boolean => !!persistentOwners.get(host)?.healthy
export function persistentCoverage(host: string): number {
	return persistentOwners.get(host)?.coverage ?? 0
}
export function persistentObservation(
	host: string,
	name: string,
	p: number,
): { value: Buffer<ArrayBuffer>; at: number } | undefined {
	return persistentOwners.get(host)?.observation(name, p)
}
export function protectedReader(
	host: string,
	logger: (m: string) => void,
	limits: Limits = PRODUCTION_LIMITS,
	bulk = false,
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
	const persistent = persistentOwners.get(host)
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

	const controller = new AbortController(),
		signal = controller.signal
	const log = packetLogger(host, logger)
	let running = false
	return {
		close() {
			controller.abort()
		},
		async readMany(
			objects: readonly ObjectPlan[],
			valid: () => boolean,
			progress: (done: number, total: number) => void,
			onField?: (name: string, parameter: number, value: Buffer, requestedAt: number) => void,
		) {
			if (running || signal.aborted) throw new Error('protected reader closed or busy')
			const seen = new Set<string>()
			const values = new Map<string, Map<number, Buffer>>()
			const flat = objects.flatMap((o) => {
				if (
					seen.has(o.name) ||
					!o.fields.length ||
					new Set(o.fields.map((f) => f.parameter)).size !== o.fields.length ||
					o.fields.some((f) => !fullSnapshotReadAllowed(o.name, f.parameter, f.width))
				)
					throw new Error('unapproved read plan ' + o.name)
				seen.add(o.name)
				values.set(o.name, new Map())
				return o.fields.map((f) => ({ name: o.name, ...f }))
			})
			if (!flat.length || flat.length > (bulk ? 4000 : 196)) throw new Error('unsupported protected plan size')
			running = true
			let done = 0
			const watcher = setInterval(() => {
				if (!valid()) controller.abort()
			}, 50)
			watcher.unref?.()
			try {
				while (done < flat.length) {
					check(signal, valid)
					const release = await acquire(host, signal, valid, limits, log)
					let fault: string | undefined
					let expired = false
					const local = new AbortController()
					const stop = () => local.abort()
					signal.addEventListener('abort', stop, { once: true })
					if (signal.aborted) stop()
					const started = Date.now()
					const cap = setTimeout(() => {
						expired = true
						local.abort()
					}, limits.sessionMs)
					const timing: Timing = {
						settle: 0,
						spacing: limits.spacing,
						observe: 0,
						timeout: limits.timeout,
						fin: limits.fin,
						ahPort: limits.port,
					}
					const link = new Link('AHNET', local.signal, log, timing, true, (r) => {
						fault ??= r
						local.abort()
					})
					const first = done
					try {
						check(local.signal, valid)
						await link.connect(host, limits.port)
						const statePath = paths(host).state,
							connectedState = load(statePath)
						if (connectedState.fault) throw new Error('AH-Net protection latched: ' + connectedState.fault)
						save(statePath, { lastStart: Date.now() })
						check(local.signal, valid)
						link.send(Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([231])]))
						const hello = await link.bytes(8, Date.now() + limits.timeout)
						if (!hello.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) || hello[7] !== 231)
							throw new Error('handshake rejected')
						const ids = new Map<string, string>(),
							byName = new Map<string, Buffer>()
						let tag: number | undefined
						const pace = async () => {
							await sleep(limits.spacing, undefined, { signal: local.signal })
							check(local.signal, valid)
						}
						const enoughTime = () => Date.now() - started + limits.timeout + limits.spacing + 100 < limits.sessionMs
						while (done < flat.length && done - first < limits.batchSize) {
							const f = flat[done]
							let sid = byName.get(f.name)
							// Plan a graceful rollover *before* issuing another request near the budget.
							// Store may contain hundreds of object registrations. Limit those as well.
							if (done > first && (!enoughTime() || (bulk && !sid && byName.size >= 80))) break
							if (!sid) {
								await pace()
								const n = Buffer.from(f.name + '\0'),
									len = Buffer.alloc(2)
								len.writeUInt16BE(n.length)
								link.send(Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, n, Buffer.from([247])]))
								const deadline = Date.now() + limits.timeout
								let b: Buffer | undefined
								let skipped = 0
								for (let i = 0; i < 128; i++) {
									if (Date.now() >= deadline) throw new Error('registration timeout ' + f.name)
									const frame = await link.frame(deadline)
									if (
										frame.length === 14 &&
										frame.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex')) &&
										(tag === undefined || frame[2] === tag)
									) {
										b = frame
										break
									}
									const known = ids.get(frame.subarray(3, 5).toString('hex'))
									const width = frame.readUInt16BE(9)
									if (
										tag !== undefined &&
										frame[2] === tag &&
										known &&
										frame.subarray(3, 5).equals(frame.subarray(5, 7)) &&
										fullSnapshotReadAllowed(known, frame.readUInt16BE(7), width)
									) {
										skipped++
										continue
									}
									throw new Error('registration mismatch ' + f.name)
								}
								if (!b) throw new Error('registration frame limit ' + f.name)
								if (skipped)
									log('DEV184 registration ' + f.name + ' ignored ' + skipped + ' interleaved known-object update(s)')
								tag = b[2]
								sid = Buffer.from(b.subarray(11, 13))
								const key = sid.toString('hex')
								if (ids.has(key) || sid.equals(Buffer.alloc(2))) throw new Error('duplicate or zero object ID')
								ids.set(key, f.name)
								byName.set(f.name, sid)
								if (done > first && !enoughTime()) break
							}
							await pace()
							const requestedAt = Date.now()
							link.send(makeMuteStateReadRequest(f.parameter, sid))
							const deadline = Date.now() + limits.timeout
							let matched = false
							for (let i = 0; i < 32; i++) {
								const r = await link.frame(deadline)
								if (
									r[2] !== tag ||
									!r.subarray(3, 5).equals(sid) ||
									!r.subarray(5, 7).equals(sid) ||
									r.readUInt16BE(7) !== f.parameter ||
									r.readUInt16BE(9) !== f.width
								)
									continue
								const value = Buffer.from(r.subarray(11, -1))
								values.get(f.name)!.set(f.parameter, value)
								onField?.(f.name, f.parameter, value, requestedAt)
								matched = true
								break
							}
							if (!matched) throw new Error('unmatched response ' + f.name + ' ' + f.parameter)
							done++
							progress(done, flat.length)
						}
						if (done === first) throw new Error('protected read made no progress')
					} catch (e) {
						if ((!signal.aborted && valid()) || expired || fault)
							fault ??= expired ? 'session budget exceeded' : String(e)
						throw e
					} finally {
						clearTimeout(cap)
						signal.removeEventListener('abort', stop)
						try {
							await link.close()
							if (link.forcedClose) fault ??= 'graceful FIN timeout'
							if (fault) {
								suspendHost(host, fault)
								log('CIRCUIT_BREAKER ' + fault)
							}
							log('SESSION END ageMs=' + (Date.now() - started) + ' reads=' + done + '/' + flat.length)
						} finally {
							release()
						}
					}
					if (fault) throw new Error(fault)
					check(signal, valid)
				}
				return { values }
			} finally {
				clearInterval(watcher)
				running = false
			}
		},
	}
}

// DEV187: isolated numbered saved-scene Patch Manager session. Read-only
// wrapper remains incapable of writes; writer requires a pre-write callback.
// No Scene 0/live snapshot or automatic retries. Shared lock, latch and budget.
const PATCH_MANAGER = Buffer.from('0a75', 'hex'),
	REGISTRY = Buffer.from('0001', 'hex')
function word(n: number) {
	const b = Buffer.alloc(2)
	b.writeUInt16BE(n)
	return b
}
function protectedPatchSession(host: string, logger: (m: string) => void, limits: Limits = PRODUCTION_LIMITS) {
	const controller = new AbortController(),
		signal = controller.signal
	let used = false
	return {
		close() {
			controller.abort()
		},
		async read(
			scene: number,
			valid: () => boolean,
			prepare?: (original: SceneImage | null) => SceneImage | undefined,
		): Promise<SceneImage | null> {
			if (used || signal.aborted) throw new Error('scene reader closed or already used')
			if (!Number.isInteger(scene) || scene < 1 || scene > 500) throw new Error('saved scene must be 1–500')
			used = true
			const log = packetLogger(host, logger)
			const watcher = setInterval(() => {
				if (!valid()) controller.abort()
			}, 50)
			watcher.unref?.()
			try {
				const release = await acquire(host, signal, valid, limits, log)
				const local = new AbortController()
				const stop = () => local.abort()
				signal.addEventListener('abort', stop, { once: true })
				if (signal.aborted) stop()
				const started = Date.now()
				let expired = false,
					fault: string | undefined
				const cap = setTimeout(() => {
					expired = true
					local.abort()
				}, limits.sessionMs)
				const timing: Timing = {
					settle: 0,
					spacing: limits.spacing,
					observe: 0,
					timeout: limits.timeout,
					fin: limits.fin,
					ahPort: limits.port,
				}
				const link = new Link(
					'PATCH',
					local.signal,
					log,
					timing,
					true,
					(r) => {
						fault ??= r
						local.abort()
					},
					15000,
					128 * 1024,
				)
				let result: SceneImage | null = null
				let preflightFailed = false
				const pace = async () => {
					await sleep(limits.spacing, undefined, { signal: local.signal })
					check(local.signal, valid)
				}
				try {
					check(local.signal, valid)
					await link.connect(host, limits.port)
					const statePath = paths(host).state,
						state = load(statePath)
					if (state.fault) throw new Error('AH-Net protection latched: ' + state.fault)
					save(statePath, { lastStart: Date.now() })
					check(local.signal, valid)
					link.send(Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([231])]))
					const hello = await link.bytes(8, Date.now() + limits.timeout)
					if (!hello.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) || hello[7] !== 231)
						throw new Error('Patch handshake rejected')
					const name = Buffer.from('Patch Manager\0', 'ascii')
					let sid: Buffer | undefined, tag: number | undefined
					// Match both captured registration targets. No guessing IDs or tags.
					const targets = [PATCH_MANAGER, REGISTRY]
					for (const target of targets) {
						await pace()
						link.send(
							Buffer.concat([
								Buffer.from('f000010000', 'hex'),
								target,
								word(4),
								word(name.length),
								name,
								Buffer.from([247]),
							]),
						)
					}
					const seenTargets = new Set<string>(),
						deadline = Date.now() + limits.timeout
					for (let i = 0; i < 2; i++) {
						const frame = await link.frame(deadline)
						const target = frame.subarray(3, 5),
							key = target.toString('hex')
						if (
							frame.length !== 14 ||
							!targets.some((t) => t.equals(target)) ||
							seenTargets.has(key) ||
							!frame.subarray(5, 11).equals(Buffer.from('000000020002', 'hex')) ||
							(tag !== undefined && frame[2] !== tag)
						)
							throw new Error('Patch registration mismatch ' + key)
						seenTargets.add(key)
						const received = Buffer.from(frame.subarray(11, 13))
						if (received.equals(Buffer.alloc(2)) || (sid && !sid.equals(received)))
							throw new Error('Patch registration ID mismatch')
						sid = received
						tag = frame[2]
					}
					if (!sid || tag === undefined) throw new Error('Patch registration incomplete')
					const send = async (op: number, payload: Buffer) => {
						await pace()
						link.send(
							Buffer.concat([
								Buffer.from('f00001', 'hex'),
								sid,
								PATCH_MANAGER,
								word(op),
								word(payload.length),
								payload,
								Buffer.from([247]),
							]),
						)
					}
					const request = async (op: 0x0104 | 0x0115) => send(op, word(scene))
					const data = async () => {
						const frame = await link.frame(Date.now() + limits.timeout)
						if (
							frame[2] !== tag ||
							!frame.subarray(3, 5).equals(PATCH_MANAGER) ||
							!frame.subarray(5, 7).equals(sid) ||
							frame.readUInt16BE(7) !== 2
						)
							throw new Error('Unexpected Patch data frame')
						return Buffer.from(frame.subarray(11, -1))
					}
					await request(0x0104)
					const first = await data()
					if (first.length !== 320) throw new Error('Invalid saved scene header')
					if (!first.every((b) => b === 0)) {
						const chunks = [first]
						for (let i = 1; i < 6; i++) {
							const b = await data()
							if (i < 5 ? b.length !== 15000 : b.length < 1 || b.length >= 15000)
								throw new Error('Invalid saved scene chunk ' + i)
							chunks.push(b)
						}
						await request(0x0115)
						const header = await data()
						if (header.length !== 6 || header.readUInt16BE(0) !== scene || header.readUInt16BE(4) !== 1240)
							throw new Error('Invalid saved scene filter header')
						const filter = await data()
						result = { scene: chunks, filter }
						validateImage(result)
					}
					if (prepare) {
						// Read destination and persist its backup/intent on the very same socket before first write.
						let image: SceneImage | undefined
						try {
							check(local.signal, valid)
							image = prepare(result)
							if (image) validateImage(image)
						} catch (e) {
							preflightFailed = true
							throw e
						}
						if (image) {
							check(local.signal, valid)
							await send(0x0105, word(scene))
							for (const chunk of image.scene) await send(0x0106, chunk)
							await send(0x0114, Buffer.alloc(0))
							await send(0x0116, Buffer.concat([word(scene), word(0), word(image.filter.length)]))
							await send(0x0116, image.filter)
							log('DEV187 UPLOAD SENT scene=' + scene + '; not verified')
						}
					}
				} catch (e) {
					if ((!preflightFailed && !signal.aborted && valid()) || expired || fault)
						fault ??= expired ? 'scene session budget exceeded' : String(e)
					throw e
				} finally {
					clearTimeout(cap)
					signal.removeEventListener('abort', stop)
					try {
						await link.close()
						if (link.forcedClose) fault ??= 'graceful FIN timeout'
						if (fault) {
							suspendHost(host, fault)
							log('CIRCUIT_BREAKER ' + fault)
						}
						log('PATCH SESSION END ageMs=' + (Date.now() - started))
					} finally {
						release()
					}
				}
				if (fault) throw new Error(fault)
				check(signal, valid)
				return result
			} finally {
				clearInterval(watcher)
			}
		},
	}
}

// Keep the public read path incapable of sending any scene writes.
export function protectedSceneReader(
	host: string,
	logger: (m: string) => void,
	limits: Limits = PRODUCTION_LIMITS,
): { close(): void; read: (scene: number, valid: () => boolean) => Promise<SceneImage | null> } {
	const persistent = persistentOwners.get(host)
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
	const session = protectedPatchSession(host, logger, limits)
	return {
		close: () => session.close(),
		read: async (scene: number, valid: () => boolean) => session.read(scene, valid),
	}
}
export function protectedSceneWriter(
	host: string,
	logger: (m: string) => void,
	limits: Limits = PRODUCTION_LIMITS,
): {
	close(): void
	write: (
		scene: number,
		valid: () => boolean,
		prepare: (original: SceneImage | null) => SceneImage | undefined,
	) => Promise<SceneImage | null>
} {
	const persistent = persistentOwners.get(host)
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
	const session = protectedPatchSession(host, logger, limits)
	return {
		close: () => session.close(),
		write: async (
			scene: number,
			valid: () => boolean,
			prepare: (original: SceneImage | null) => SceneImage | undefined,
		) => session.read(scene, valid, prepare),
	}
}
