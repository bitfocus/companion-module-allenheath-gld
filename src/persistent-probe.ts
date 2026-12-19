import { createProcessingSession } from './ahnet.js'
import { storeSnapshotObjects } from './full-snapshot.js'

// A bounded off-service experiment, not a cache for Store or control feedback.
export function persistentProbePlan(): {
	fields: import('./processing.js').ProcessingField[]
	name: string
	bytes: number
	family: string
}[] {
	const objects = storeSnapshotObjects()
	const input = new Set([
		0x1600 + 37,
		0x1600 + 39,
		0x1690 + 37,
		0x1690 + 39,
		0x1630 + 37,
		0x1630 + 39,
		0x16c0 + 37,
		0x16c0 + 39,
		0x2800 + 37 * 30,
		0x2800 + 39 * 30,
	])
	const dca = new Set([0x1000, 0x1010])
	const mix = new Set([0x128a, 0x12b2, 0x1285, 0x12ad])
	return objects
		.map((o) => ({
			...o,
			fields: o.fields.filter((f) =>
				o.name === 'Input Mixer'
					? input.has(f.parameter)
					: o.name === 'DCA Levels and Mutes'
						? dca.has(f.parameter)
						: o.name === 'Mix Mixer'
							? mix.has(f.parameter)
							: /^(Parametric EQ, Input Channel |Compressor, Input Channel |Gate, Input Channel |Highpass Filter Input Channel )(38|40)$/.test(
									o.name,
								),
			),
		}))
		.filter((o) => o.fields.length)
}
const key = (name: string, p: number) => `${name} / 0x${p.toString(16)}`
export async function probePersistentState(
	host: string,
	valid: () => boolean,
	log: (s: string) => void,
	port?: number,
	observeMs = 30000,
): Promise<{
	total: number
	objects: number
	baselineMs: number
	reuseMs: number
	freshMs: number
	reusedConnections: number
	frames: number
	matchedFrames: number
	unmatchedFrames: number
	changed: number
	idleExact: number
	idleMissing: number
	idleWrong: number
	idleUnchangedMismatch: number
	reuseMismatch: number
}> {
	const plan = persistentProbePlan(),
		total = plan.reduce((n, o) => n + o.fields.length, 0),
		expected = new Map(plan.flatMap((o) => o.fields.map((f) => [key(o.name, f.parameter), f.width] as const)))
	const session = createProcessingSession(host, log, port, 8)
	let fresh: ReturnType<typeof createProcessingSession> | undefined
	const assertValid = () => {
		if (!valid()) throw new Error('Persistent probe invalidated')
	}
	const read = async (s: typeof session) => {
		const values = new Map<string, Buffer>()
		for (const o of plan) {
			assertValid()
			const response = await s.read(o.name, o.fields)
			assertValid()
			for (const f of o.fields) {
				const b = response.get(f.parameter)
				if (!b || b.length !== f.width) throw new Error(`Incomplete probe: ${key(o.name, f.parameter)}`)
				values.set(key(o.name, f.parameter), Buffer.from(b))
			}
		}
		return values
	}
	// Cancel active transport even when blocked awaiting a reply; no new recalls are blocked by this diagnostic.
	const cancel = setInterval(() => {
		if (!valid()) {
			session.close()
			fresh?.close()
		}
	}, 100)
	try {
		let t = Date.now()
		const baseline = await read(session),
			baselineMs = Date.now() - t
		assertValid()
		if (session.connections !== 1 || session.fallback) throw new Error('Baseline transport not clean')
		log(`DEV143 BASELINE ${baseline.size}/${total} objects=${plan.length} elapsedMs=${baselineMs}`)
		const events = new Map<string, Buffer>()
		let matchedFrames = 0,
			unmatchedFrames = 0
		log(
			`DEV143 OBSERVE START ${observeMs / 1000}s: change unused CH38/40 fader, mute, EQ, compressor or gate physically now; then hold settings steady for final comparison`,
		)
		const frames = await session.observeIdle(observeMs, valid, (e) => {
			const k = e.name ? key(e.name, e.parameter) : ''
			if (expected.get(k) === e.width) {
				matchedFrames++
				events.set(k, Buffer.from(e.raw))
				if (matchedFrames <= 60) log(`DEV143 IDLE MATCH ${k} raw=${e.raw.toString('hex')}`)
			} else {
				unmatchedFrames++
				if (unmatchedFrames <= 20) log(`DEV143 IDLE UNMATCHED ${e.header} raw=${e.raw.toString('hex').slice(0, 160)}`)
			}
		})
		log('DEV143 OBSERVE END: keep all settings unchanged')
		assertValid()
		t = Date.now()
		const reused = await read(session),
			reuseMs = Date.now() - t
		const reusedConnections = session.connections
		if (reusedConnections !== 1 || session.fallback) throw new Error('Persistent transport failed reuse')
		session.close()
		fresh = createProcessingSession(host, log, port, 8)
		t = Date.now()
		const independent = await read(fresh),
			freshMs = Date.now() - t
		assertValid()
		if (fresh.connections !== 1 || fresh.fallback) throw new Error('Independent transport not clean')
		let changed = 0,
			idleExact = 0,
			idleMissing = 0,
			idleWrong = 0,
			reuseMismatch = 0,
			idleUnchangedMismatch = 0
		for (const [k, ref] of independent) {
			const b = baseline.get(k)!,
				r = reused.get(k)!,
				event = events.get(k)
			if (!r.equals(ref)) {
				reuseMismatch++
				log(`DEV143 REUSE MISMATCH ${k} reused=${r.toString('hex')} independent=${ref.toString('hex')}`)
			}
			if (!b.equals(ref)) {
				changed++
				if (!event) idleMissing++
				else if (event.equals(ref)) idleExact++
				else idleWrong++
				log(
					`DEV143 CHANGE ${k} baseline=${b.toString('hex')} fresh=${ref.toString('hex')} idle=${event?.toString('hex') ?? 'NONE'}`,
				)
			} else if (event && !event.equals(ref)) {
				idleUnchangedMismatch++
				log(`DEV143 IDLE FINAL MISMATCH ${k}`)
			}
		}
		const result = {
			total,
			objects: plan.length,
			baselineMs,
			reuseMs,
			freshMs,
			reusedConnections,
			frames,
			matchedFrames,
			unmatchedFrames,
			changed,
			idleExact,
			idleMissing,
			idleWrong,
			idleUnchangedMismatch,
			reuseMismatch,
		}
		log(
			`DEV143 RESULT ${reuseMismatch ? 'REUSE_DIFFERS' : !changed ? 'NO_CHANGED_SAMPLE' : idleExact === changed && !idleUnchangedMismatch ? 'IDLE_SAMPLE_MATCH' : 'IDLE_SAMPLE_INCOMPLETE'} ${JSON.stringify(result)}; diagnostic only; no writes or cache updates`,
		)
		return result
	} finally {
		clearInterval(cancel)
		session.close()
		fresh?.close()
	}
}

/** DEV144: bounded keepalive/reconnect experiment. No data promoted to production. */
export function persistentLongPlan(): import('./processing.js').ProcessingObject[] {
	const base = persistentProbePlan()
	const strip = storeSnapshotObjects().filter((o) => o.family === 'Strip state')
	return [...base.filter((o) => o.family !== 'Strip state'), ...strip]
}
export async function probePersistentLong(
	host: string,
	valid: () => boolean,
	log: (s: string) => void,
	port?: number,
	observeMs = 90000,
	heartbeatMs = 8000,
): Promise<{
	total: number
	objects: number
	baselineMs: number
	reuseMs: number
	freshMs: number
	opened: number
	reconnects: number
	heartbeats: number
	heartbeatChanged: number
	gap: boolean
	matchedFrames: number
	unmatchedFrames: number
	changed: number
	idleExact: number
	idleMissing: number
	idleWrong: number
	idleUnchangedMismatch: number
	reuseMismatch: number
}> {
	if (
		!Number.isFinite(observeMs) ||
		observeMs < 1 ||
		observeMs > 120000 ||
		!Number.isFinite(heartbeatMs) ||
		heartbeatMs < 1 ||
		heartbeatMs > 15000
	)
		throw new Error('Invalid probe timing')
	const plan = persistentLongPlan(),
		total = plan.reduce((n, o) => n + o.fields.length, 0),
		expected = new Map(plan.flatMap((o) => o.fields.map((f) => [key(o.name, f.parameter), f.width] as const)))
	const heartbeat = plan.find((o) => o.name === 'Input Mixer')!.fields.find((f) => f.parameter === 0x1625)!
	let session: ReturnType<typeof createProcessingSession> | undefined, fresh: typeof session
	let opened = 0,
		reconnects = 0,
		heartbeats = 0,
		heartbeatChanged = 0,
		matchedFrames = 0,
		unmatchedFrames = 0,
		gap = false
	const events = new Map<string, Buffer>()
	const assertValid = () => {
		if (!valid()) throw new Error('Persistent probe invalidated')
	}
	const open = () => {
		assertValid()
		opened++
		return createProcessingSession(host, log, port, 8)
	}
	const read = async (s: ReturnType<typeof createProcessingSession>) => {
		const values = new Map<string, Buffer>()
		for (const o of plan)
			for (let i = 0; i < o.fields.length; i += 32) {
				assertValid()
				const fields = o.fields.slice(i, i + 32),
					response = await s.read(o.name, fields)
				assertValid()
				for (const f of fields) {
					const b = response.get(f.parameter)
					if (!b || b.length !== f.width) throw new Error(`Incomplete probe: ${key(o.name, f.parameter)}`)
					values.set(key(o.name, f.parameter), Buffer.from(b))
				}
			}
		if (s.connections !== 1 || s.fallback) throw new Error('Probe transport not clean')
		return values
	}
	const cancel = setInterval(() => {
		if (!valid()) {
			session?.close()
			fresh?.close()
		}
	}, 50)
	try {
		session = open()
		let t = Date.now()
		const baseline = await read(session),
			baselineMs = Date.now() - t
		log(`DEV144 BASELINE ${baseline.size}/${total} objects=${plan.length} elapsedMs=${baselineMs}`)
		let lastHeartbeat = baseline.get(key('Input Mixer', heartbeat.parameter))!
		const start = Date.now(),
			end = start + observeMs
		log(
			`DEV144 OBSERVE START ${observeMs / 1000}s heartbeat=${heartbeatMs / 1000}s: adjust unused input, DCA, mix or FX and processing; hold settings steady near end`,
		)
		while (Date.now() < end) {
			assertValid()
			try {
				const interval = Math.min(heartbeatMs, end - Date.now())
				if (interval <= 0) break
				await session.observeIdle(interval, valid, (e) => {
					const k = e.name ? key(e.name, e.parameter) : ''
					if (expected.get(k) === e.width) {
						matchedFrames++
						events.set(k, Buffer.from(e.raw))
						if (matchedFrames <= 100) log(`DEV144 IDLE MATCH ${k} raw=${e.raw.toString('hex')}`)
					} else {
						unmatchedFrames++
						if (unmatchedFrames <= 20)
							log(`DEV144 IDLE UNMATCHED ${e.header} raw=${e.raw.toString('hex').slice(0, 160)}`)
					}
				})
				assertValid()
				if (Date.now() >= end) break
				const reply = await session.read('Input Mixer', [heartbeat])
				const v = reply.get(heartbeat.parameter)
				if (!v || v.length !== heartbeat.width || session.connections !== 1 || session.fallback)
					throw new Error('Heartbeat incomplete')
				heartbeats++
				if (!v.equals(lastHeartbeat)) heartbeatChanged++
				lastHeartbeat = Buffer.from(v)
				log(`DEV144 HEARTBEAT OK count=${heartbeats} elapsedMs=${Date.now() - start} raw=${v.toString('hex')}`)
			} catch (e) {
				assertValid()
				gap = true
				session.close()
				if (reconnects >= 2) throw new Error(`Persistent reconnect limit: ${String(e)}`, { cause: e })
				reconnects++
				log(`DEV144 MONITORING GAP reconnect=${reconnects} ${String(e)}`)
				session = open()
				const refreshed = await read(session)
				lastHeartbeat = refreshed.get(key('Input Mixer', heartbeat.parameter))!
				log(`DEV144 REBASELINE ${refreshed.size}/${total}; monitoring gap not repaired by reread`)
			}
		}
		log('DEV144 OBSERVE END: keep settings unchanged')
		assertValid()
		t = Date.now()
		const reused = await read(session),
			reuseMs = Date.now() - t
		session.close()
		fresh = open()
		t = Date.now()
		const independent = await read(fresh),
			freshMs = Date.now() - t
		assertValid()
		let changed = 0,
			idleExact = 0,
			idleMissing = 0,
			idleWrong = 0,
			reuseMismatch = 0,
			idleUnchangedMismatch = 0
		for (const [k, ref] of independent) {
			const b = baseline.get(k)!,
				r = reused.get(k)!,
				event = events.get(k)
			if (!r.equals(ref)) {
				reuseMismatch++
				log(`DEV144 REUSE MISMATCH ${k} reused=${r.toString('hex')} independent=${ref.toString('hex')}`)
			}
			if (!b.equals(ref)) {
				changed++
				if (!event) idleMissing++
				else if (event.equals(ref)) idleExact++
				else idleWrong++
				log(
					`DEV144 CHANGE ${k} baseline=${b.toString('hex')} fresh=${ref.toString('hex')} idle=${event?.toString('hex') ?? 'NONE'}`,
				)
			} else if (event && !event.equals(ref)) {
				idleUnchangedMismatch++
				log(`DEV144 IDLE FINAL MISMATCH ${k}`)
			}
		}
		const result = {
			total,
			objects: plan.length,
			baselineMs,
			reuseMs,
			freshMs,
			opened,
			reconnects,
			heartbeats,
			heartbeatChanged,
			gap,
			matchedFrames,
			unmatchedFrames,
			changed,
			idleExact,
			idleMissing,
			idleWrong,
			idleUnchangedMismatch,
			reuseMismatch,
		}
		log(
			`DEV144 RESULT ${reuseMismatch ? 'REUSE_DIFFERS' : gap ? 'MONITORING_GAP' : !changed ? 'NO_CHANGED_SAMPLE' : idleExact === changed && !idleUnchangedMismatch ? 'IDLE_SAMPLE_MATCH' : 'IDLE_SAMPLE_INCOMPLETE'} ${JSON.stringify(result)}; heartbeat replies excluded from idle events; read windows may miss events; diagnostic only; no writes or cache updates`,
		)
		return result
	} finally {
		clearInterval(cancel)
		session?.close()
		fresh?.close()
	}
}

/** DEV145: subscription-aware longevity experiment; no repeated full reads on an existing subscription. */
export async function probeSubscriptionState(
	host: string,
	valid: () => boolean,
	log: (s: string) => void,
	port?: number,
	observeMs = 90000,
	heartbeatMs = 8000,
): Promise<{
	total: number
	objects: number
	baselineMs: number
	freshMs: number
	observationMs: number
	opened: number
	reconnects: number
	heartbeats: number
	gap: boolean
	matchedFrames: number
	unmatchedFrames: number
	ackFrames: number
	repeat: { acks: number; values: number }
	changed: number
	idleExact: number
	idleMissing: number
	idleWrong: number
	idleUnchangedMismatch: number
}> {
	if (
		!Number.isFinite(observeMs) ||
		observeMs < 1 ||
		observeMs > 120000 ||
		!Number.isFinite(heartbeatMs) ||
		heartbeatMs < 1 ||
		heartbeatMs > 15000
	)
		throw new Error('Invalid probe timing')
	const plan = persistentLongPlan(),
		total = plan.reduce((n, o) => n + o.fields.length, 0),
		expected = new Map(plan.flatMap((o) => o.fields.map((f) => [key(o.name, f.parameter), f.width] as const)))
	const input = storeSnapshotObjects().find((o) => o.name === 'Input Mixer')!
	const reserve = input.fields.filter(
		(f) => f.parameter >= 0x1600 && f.parameter < 0x1630 && !expected.has(key(input.name, f.parameter)),
	)
	const repeated = input.fields.find((f) => f.parameter === 0x1625)!
	if (reserve.length < Math.ceil(observeMs / heartbeatMs) - 1)
		throw new Error('Insufficient fresh subscription targets')
	let session: ReturnType<typeof createProcessingSession> | undefined, fresh: typeof session
	let opened = 0,
		reconnects = 0,
		heartbeats = 0,
		matchedFrames = 0,
		unmatchedFrames = 0,
		ackFrames = 0,
		gap = false,
		index = 0
	const events = new Map<string, Buffer>()
	const assertValid = () => {
		if (!valid()) throw new Error('Persistent probe invalidated')
	}
	const open = () => {
		assertValid()
		opened++
		return createProcessingSession(host, log, port, 8)
	}
	const read = async (s: ReturnType<typeof createProcessingSession>) => {
		const values = new Map<string, Buffer>()
		for (const o of plan)
			for (let i = 0; i < o.fields.length; i += 32) {
				assertValid()
				const fields = o.fields.slice(i, i + 32),
					response = await s.read(o.name, fields)
				assertValid()
				for (const f of fields) {
					const b = response.get(f.parameter)
					if (!b || b.length !== f.width) throw new Error(`Incomplete probe: ${key(o.name, f.parameter)}`)
					values.set(key(o.name, f.parameter), Buffer.from(b))
				}
			}
		if (s.connections !== 1 || s.fallback) throw new Error('Probe transport not clean')
		return values
	}
	const event = (e: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => {
		if (e.parameter === 8 && e.width === 0) {
			ackFrames++
			return
		}
		const k = e.name ? key(e.name, e.parameter) : ''
		if (expected.get(k) === e.width) {
			matchedFrames++
			events.set(k, Buffer.from(e.raw))
			if (matchedFrames <= 100) log(`DEV145 UPDATE ${k} raw=${e.raw.toString('hex')}`)
		} else {
			unmatchedFrames++
			if (unmatchedFrames <= 20) log(`DEV145 OTHER ${e.header} raw=${e.raw.toString('hex').slice(0, 160)}`)
		}
	}
	const cancel = setInterval(() => {
		if (!valid()) {
			session?.close()
			fresh?.close()
		}
	}, 50)
	try {
		session = open()
		const t = Date.now(),
			baseline = await read(session),
			baselineMs = Date.now() - t
		log(`DEV145 BASELINE ${baseline.size}/${total} objects=${plan.length} elapsedMs=${baselineMs}`)
		const repeat = await session.probeRepeat(input.name, repeated, valid, event)
		assertValid()
		log(`DEV145 DUPLICATE SUBSCRIPTION ack=${repeat.acks} value=${repeat.values}; no value is not a transport failure`)
		const start = Date.now(),
			end = start + observeMs
		log(
			`DEV145 OBSERVE START ${observeMs / 1000}s fresh-subscription interval=${heartbeatMs / 1000}s; change unused mixer settings, hold steady near end`,
		)
		while (Date.now() < end) {
			assertValid()
			try {
				const interval = Math.min(heartbeatMs, end - Date.now())
				if (interval <= 0) break
				await session.observeIdle(interval, valid, event)
				assertValid()
				if (Date.now() >= end) break
				const field = reserve[index++]
				if (!field) throw new Error('Fresh subscription budget exhausted')
				const reply = await session.read(input.name, [field], (e) => {
					if (e.name === input.name && e.parameter === field.parameter && e.width === field.width) return
					event(e)
				})
				const v = reply.get(field.parameter)
				if (!v || v.length !== field.width || session.connections !== 1 || session.fallback)
					throw new Error('Fresh subscription incomplete')
				heartbeats++
				log(
					`DEV145 FRESH SUBSCRIPTION OK count=${heartbeats} elapsedMs=${Date.now() - start} param=0x${field.parameter.toString(16)} raw=${v.toString('hex')}`,
				)
			} catch (e) {
				assertValid()
				gap = true
				session.close()
				if (reconnects >= 2) throw new Error(`Persistent reconnect limit: ${String(e)}`, { cause: e })
				reconnects++
				log(`DEV145 MONITORING GAP reconnect=${reconnects} ${String(e)}`)
				session = open()
				const refreshed = await read(session)
				log(`DEV145 REBASELINE ${refreshed.size}/${total}; monitoring gap not repaired by reread`)
			}
		}
		log('DEV145 OBSERVE END: keep settings unchanged')
		assertValid()
		const observationMs = Date.now() - start
		session.close()
		fresh = open()
		const ft = Date.now(),
			independent = await read(fresh),
			freshMs = Date.now() - ft
		assertValid()
		let changed = 0,
			idleExact = 0,
			idleMissing = 0,
			idleWrong = 0,
			idleUnchangedMismatch = 0
		for (const [k, ref] of independent) {
			const b = baseline.get(k)!,
				e = events.get(k)
			if (!b.equals(ref)) {
				changed++
				if (!e) idleMissing++
				else if (e.equals(ref)) idleExact++
				else idleWrong++
				log(
					`DEV145 CHANGE ${k} baseline=${b.toString('hex')} fresh=${ref.toString('hex')} event=${e?.toString('hex') ?? 'NONE'}`,
				)
			} else if (e && !e.equals(ref)) {
				idleUnchangedMismatch++
				log(`DEV145 FINAL MISMATCH ${k}`)
			}
		}
		const result = {
			total,
			objects: plan.length,
			baselineMs,
			freshMs,
			observationMs,
			opened,
			reconnects,
			heartbeats,
			gap,
			matchedFrames,
			unmatchedFrames,
			ackFrames,
			repeat,
			changed,
			idleExact,
			idleMissing,
			idleWrong,
			idleUnchangedMismatch,
		}
		log(
			`DEV145 RESULT ${gap ? 'MONITORING_GAP' : !changed ? 'NO_CHANGED_SAMPLE' : idleExact === changed && !idleUnchangedMismatch ? 'IDLE_SAMPLE_MATCH' : 'IDLE_SAMPLE_INCOMPLETE'} ${JSON.stringify(result)}; independent final read; no writes or cache updates`,
		)
		return result
	} finally {
		clearInterval(cancel)
		session?.close()
		fresh?.close()
	}
}

/** DEV146: ACK-aware longevity experiment; no changes to production reads. */
export async function probeAcknowledgedState(
	host: string,
	valid: () => boolean,
	log: (s: string) => void,
	port?: number,
	observeMs = 300000,
	heartbeatMs = 8000,
): Promise<{
	total: number
	objects: number
	baselineMs: number
	freshMs: number
	observationMs: number
	opened: number
	reconnects: number
	heartbeats: number
	acknowledgements: number
	gap: boolean
	matchedFrames: number
	unmatchedFrames: number
	ackFrames: number
	repeat: { acks: number; values: number }
	changed: number
	idleExact: number
	idleMissing: number
	idleWrong: number
	idleUnchangedMismatch: number
}> {
	if (
		!Number.isFinite(observeMs) ||
		observeMs < 1 ||
		observeMs > 300000 ||
		!Number.isFinite(heartbeatMs) ||
		heartbeatMs < 1 ||
		heartbeatMs > 15000
	)
		throw new Error('Invalid probe timing')
	const plan = persistentLongPlan(),
		total = plan.reduce((n, o) => n + o.fields.length, 0),
		expected = new Map(plan.flatMap((o) => o.fields.map((f) => [key(o.name, f.parameter), f.width] as const)))
	const input = storeSnapshotObjects().find((o) => o.name === 'Input Mixer')!
	const reserve = input.fields.filter(
		(f) => f.parameter >= 0x1600 && f.parameter < 0x1630 && !expected.has(key(input.name, f.parameter)),
	)
	const repeated = input.fields.find((f) => f.parameter === 0x1625)!
	if (reserve.length < Math.ceil(observeMs / heartbeatMs) - 1)
		throw new Error('Insufficient fresh subscription targets')
	let session: ReturnType<typeof createProcessingSession> | undefined, fresh: typeof session
	const reconnects = 0
	let opened = 0,
		heartbeats = 0,
		matchedFrames = 0,
		unmatchedFrames = 0,
		ackFrames = 0,
		gap = false,
		index = 0
	const events = new Map<string, Buffer>()
	const assertValid = () => {
		if (!valid()) throw new Error('Persistent probe invalidated')
	}
	const open = () => {
		assertValid()
		opened++
		return createProcessingSession(host, log, port, 8, true)
	}
	const read = async (s: ReturnType<typeof createProcessingSession>) => {
		const values = new Map<string, Buffer>()
		for (const o of plan)
			for (let i = 0; i < o.fields.length; i += 32) {
				assertValid()
				const fields = o.fields.slice(i, i + 32),
					response = await s.read(o.name, fields)
				assertValid()
				for (const f of fields) {
					const b = response.get(f.parameter)
					if (!b || b.length !== f.width) throw new Error(`Incomplete probe: ${key(o.name, f.parameter)}`)
					values.set(key(o.name, f.parameter), Buffer.from(b))
				}
			}
		if (s.connections !== 1 || s.fallback) throw new Error('Probe transport not clean')
		return values
	}
	const event = (e: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => {
		if (e.parameter === 8 && e.width === 0) {
			ackFrames++
			return
		}
		const k = e.name ? key(e.name, e.parameter) : ''
		if (expected.get(k) === e.width) {
			matchedFrames++
			events.set(k, Buffer.from(e.raw))
			if (matchedFrames <= 100) log(`DEV146 UPDATE ${k} raw=${e.raw.toString('hex')}`)
		} else {
			unmatchedFrames++
			if (unmatchedFrames <= 20) log(`DEV146 OTHER ${e.header} raw=${e.raw.toString('hex').slice(0, 160)}`)
		}
	}
	const cancel = setInterval(() => {
		if (!valid()) {
			session?.close()
			fresh?.close()
		}
	}, 50)
	try {
		session = open()
		const t = Date.now(),
			baseline = await read(session),
			baselineMs = Date.now() - t
		log(`DEV146 BASELINE ${baseline.size}/${total} objects=${plan.length} elapsedMs=${baselineMs}`)
		const repeat = await session.probeRepeat(input.name, repeated, valid, event)
		assertValid()
		log(`DEV146 DUPLICATE SUBSCRIPTION ack=${repeat.acks} value=${repeat.values}; no value is not a transport failure`)
		const start = Date.now(),
			end = start + observeMs
		log(
			`DEV146 OBSERVE START ${observeMs / 1000}s fresh-subscription interval=${heartbeatMs / 1000}s; change unused mixer settings, hold steady near end`,
		)
		while (Date.now() < end) {
			assertValid()
			try {
				const interval = Math.min(heartbeatMs, end - Date.now())
				if (interval <= 0) break
				await session.observeIdle(interval, valid, event)
				assertValid()
				if (Date.now() >= end) break
				const field = reserve[index++]
				if (!field) throw new Error('Fresh subscription budget exhausted')
				const reply = await session.read(input.name, [field], (e) => {
					if (e.name === input.name && e.parameter === field.parameter && e.width === field.width) return
					event(e)
				})
				const v = reply.get(field.parameter)
				if (!v || v.length !== field.width || session.connections !== 1 || session.fallback)
					throw new Error('Fresh subscription incomplete')
				heartbeats++
				log(
					`DEV146 FRESH SUBSCRIPTION OK count=${heartbeats} elapsedMs=${Date.now() - start} param=0x${field.parameter.toString(16)} raw=${v.toString('hex')}`,
				)
			} catch (e) {
				assertValid()
				gap = true
				session.close()
				log(
					`DEV146 MONITORING GAP elapsedMs=${Date.now() - start} ${String(e)}; stop observation, verify independently`,
				)
				break
			}
		}
		log('DEV146 OBSERVE END: keep settings unchanged')
		assertValid()
		const observationMs = Date.now() - start,
			acknowledgements = session.acknowledgements
		session.close()
		fresh = open()
		const ft = Date.now(),
			independent = await read(fresh),
			freshMs = Date.now() - ft
		assertValid()
		let changed = 0,
			idleExact = 0,
			idleMissing = 0,
			idleWrong = 0,
			idleUnchangedMismatch = 0
		for (const [k, ref] of independent) {
			const b = baseline.get(k)!,
				e = events.get(k)
			if (!b.equals(ref)) {
				changed++
				if (!e) idleMissing++
				else if (e.equals(ref)) idleExact++
				else idleWrong++
				log(
					`DEV146 CHANGE ${k} baseline=${b.toString('hex')} fresh=${ref.toString('hex')} event=${e?.toString('hex') ?? 'NONE'}`,
				)
			} else if (e && !e.equals(ref)) {
				idleUnchangedMismatch++
				log(`DEV146 FINAL MISMATCH ${k}`)
			}
		}
		const result = {
			total,
			objects: plan.length,
			baselineMs,
			freshMs,
			observationMs,
			opened,
			reconnects,
			heartbeats,
			acknowledgements,
			gap,
			matchedFrames,
			unmatchedFrames,
			ackFrames,
			repeat,
			changed,
			idleExact,
			idleMissing,
			idleWrong,
			idleUnchangedMismatch,
		}
		log(
			`DEV146 RESULT ${gap ? 'MONITORING_GAP' : !changed ? 'NO_CHANGED_SAMPLE' : idleExact === changed && !idleUnchangedMismatch ? 'IDLE_SAMPLE_MATCH' : 'IDLE_SAMPLE_INCOMPLETE'} ${JSON.stringify(result)}; independent final read; no writes or cache updates`,
		)
		return result
	} finally {
		clearInterval(cancel)
		session?.close()
		fresh?.close()
	}
}

/** DEV147: ACK-aware longevity experiment; no changes to production reads. */
export async function probeIdentifiedState(
	host: string,
	valid: () => boolean,
	log: (s: string) => void,
	port?: number,
	observeMs = 300000,
	heartbeatMs = 8000,
): Promise<{
	total: number
	objects: number
	baselineMs: number
	freshMs: number
	observationMs: number
	opened: number
	reconnects: number
	heartbeats: number
	acknowledgements: number
	gap: boolean
	matchedFrames: number
	unmatchedFrames: number
	ackFrames: number
	repeat: { acks: number; values: number }
	changed: number
	idleExact: number
	idleMissing: number
	idleWrong: number
	idleUnchangedMismatch: number
}> {
	if (
		!Number.isFinite(observeMs) ||
		observeMs < 1 ||
		observeMs > 300000 ||
		!Number.isFinite(heartbeatMs) ||
		heartbeatMs < 1 ||
		heartbeatMs > 15000
	)
		throw new Error('Invalid probe timing')
	const plan = persistentLongPlan(),
		total = plan.reduce((n, o) => n + o.fields.length, 0),
		expected = new Map(plan.flatMap((o) => o.fields.map((f) => [key(o.name, f.parameter), f.width] as const)))
	const input = storeSnapshotObjects().find((o) => o.name === 'Input Mixer')!
	const reserve = input.fields.filter(
		(f) => f.parameter >= 0x1600 && f.parameter < 0x1630 && !expected.has(key(input.name, f.parameter)),
	)
	const repeated = input.fields.find((f) => f.parameter === 0x1625)!
	if (reserve.length < Math.ceil(observeMs / heartbeatMs) - 1)
		throw new Error('Insufficient fresh subscription targets')
	let session: ReturnType<typeof createProcessingSession> | undefined, fresh: typeof session
	const reconnects = 0
	let opened = 0,
		heartbeats = 0,
		matchedFrames = 0,
		unmatchedFrames = 0,
		ackFrames = 0,
		gap = false,
		index = 0
	const events = new Map<string, Buffer>()
	const assertValid = () => {
		if (!valid()) throw new Error('Persistent probe invalidated')
	}
	const open = (identify = false) => {
		assertValid()
		opened++
		return createProcessingSession(host, log, port, 8, true, identify)
	}
	const read = async (s: ReturnType<typeof createProcessingSession>) => {
		const values = new Map<string, Buffer>()
		for (const o of plan)
			for (let i = 0; i < o.fields.length; i += 32) {
				assertValid()
				const fields = o.fields.slice(i, i + 32),
					response = await s.read(o.name, fields)
				assertValid()
				for (const f of fields) {
					const b = response.get(f.parameter)
					if (!b || b.length !== f.width) throw new Error(`Incomplete probe: ${key(o.name, f.parameter)}`)
					values.set(key(o.name, f.parameter), Buffer.from(b))
				}
			}
		if (s.connections !== 1 || s.fallback) throw new Error('Probe transport not clean')
		return values
	}
	const event = (e: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => {
		if (e.parameter === 8 && e.width === 0) {
			ackFrames++
			return
		}
		const k = e.name ? key(e.name, e.parameter) : ''
		if (expected.get(k) === e.width) {
			matchedFrames++
			events.set(k, Buffer.from(e.raw))
			if (matchedFrames <= 100) log(`DEV147 UPDATE ${k} raw=${e.raw.toString('hex')}`)
		} else {
			unmatchedFrames++
			if (unmatchedFrames <= 20) log(`DEV147 OTHER ${e.header} raw=${e.raw.toString('hex').slice(0, 160)}`)
		}
	}
	const cancel = setInterval(() => {
		if (!valid()) {
			session?.close()
			fresh?.close()
		}
	}, 50)
	try {
		session = open(true)
		const t = Date.now(),
			baseline = await read(session),
			baselineMs = Date.now() - t
		log(`DEV147 BASELINE ${baseline.size}/${total} objects=${plan.length} elapsedMs=${baselineMs}`)
		const repeat = await session.probeRepeat(input.name, repeated, valid, event)
		assertValid()
		log(`DEV147 DUPLICATE SUBSCRIPTION ack=${repeat.acks} value=${repeat.values}; no value is not a transport failure`)
		const start = Date.now(),
			end = start + observeMs
		log(
			`DEV147 OBSERVE START ${observeMs / 1000}s fresh-subscription interval=${heartbeatMs / 1000}s; change unused mixer settings, hold steady near end`,
		)
		while (Date.now() < end) {
			assertValid()
			try {
				const interval = Math.min(heartbeatMs, end - Date.now())
				if (interval <= 0) break
				await session.observeIdle(interval, valid, event)
				assertValid()
				if (Date.now() >= end) break
				const field = reserve[index++]
				if (!field) throw new Error('Fresh subscription budget exhausted')
				const reply = await session.read(input.name, [field], (e) => {
					if (e.name === input.name && e.parameter === field.parameter && e.width === field.width) return
					event(e)
				})
				const v = reply.get(field.parameter)
				if (!v || v.length !== field.width || session.connections !== 1 || session.fallback)
					throw new Error('Fresh subscription incomplete')
				heartbeats++
				log(
					`DEV147 FRESH SUBSCRIPTION OK count=${heartbeats} elapsedMs=${Date.now() - start} param=0x${field.parameter.toString(16)} raw=${v.toString('hex')}`,
				)
			} catch (e) {
				assertValid()
				gap = true
				session.close()
				log(
					`DEV147 MONITORING GAP elapsedMs=${Date.now() - start} ${String(e)}; stop observation, verify independently`,
				)
				break
			}
		}
		log('DEV147 OBSERVE END: keep settings unchanged')
		assertValid()
		const observationMs = Date.now() - start,
			acknowledgements = session.acknowledgements
		session.close()
		fresh = open()
		const ft = Date.now(),
			independent = await read(fresh),
			freshMs = Date.now() - ft
		assertValid()
		let changed = 0,
			idleExact = 0,
			idleMissing = 0,
			idleWrong = 0,
			idleUnchangedMismatch = 0
		for (const [k, ref] of independent) {
			const b = baseline.get(k)!,
				e = events.get(k)
			if (!b.equals(ref)) {
				changed++
				if (!e) idleMissing++
				else if (e.equals(ref)) idleExact++
				else idleWrong++
				log(
					`DEV147 CHANGE ${k} baseline=${b.toString('hex')} fresh=${ref.toString('hex')} event=${e?.toString('hex') ?? 'NONE'}`,
				)
			} else if (e && !e.equals(ref)) {
				idleUnchangedMismatch++
				log(`DEV147 FINAL MISMATCH ${k}`)
			}
		}
		const result = {
			total,
			objects: plan.length,
			baselineMs,
			freshMs,
			observationMs,
			opened,
			reconnects,
			heartbeats,
			acknowledgements,
			gap,
			matchedFrames,
			unmatchedFrames,
			ackFrames,
			repeat,
			changed,
			idleExact,
			idleMissing,
			idleWrong,
			idleUnchangedMismatch,
		}
		log(
			`DEV147 RESULT ${gap ? 'MONITORING_GAP' : !changed ? 'NO_CHANGED_SAMPLE' : idleExact === changed && !idleUnchangedMismatch ? 'IDLE_SAMPLE_MATCH' : 'IDLE_SAMPLE_INCOMPLETE'} ${JSON.stringify(result)}; independent final read; no writes or cache updates`,
		)
		return result
	} finally {
		clearInterval(cancel)
		session?.close()
		fresh?.close()
	}
}

/** DEV150: capture-derived native stream and short EQ notifications. Experimental shadow state only. */
export async function probeNativeSession(
	host: string,
	valid: () => boolean,
	log: (s: string) => void,
	port?: number,
	observeMs = 120000,
	showManager = false,
): Promise<{
	total: number
	objects: number
	baselineMs: number
	freshMs: number
	observationMs: number
	streamFrames: number
	streamHz: number
	pairedControls: number
	gap: boolean
	subscriptionError: boolean
	matchedFrames: number
	otherFrames: number
	eqEvents: number
	eqDirty: string[]
	changed: number
	idleExact: number
	idleMissing: number
	idleWrong: number
	idleUnchangedMismatch: number
	eqRefreshRequired: number
}> {
	if (!Number.isFinite(observeMs) || observeMs < 1 || observeMs > 300000) throw new Error('Invalid native probe timing')
	const plan = persistentLongPlan(),
		total = plan.reduce((n, o) => n + o.fields.length, 0),
		expected = new Map(plan.flatMap((o) => o.fields.map((f) => [key(o.name, f.parameter), f.width] as const)))
	const eqNames = ['Parametric EQ, Input Channel 38', 'Parametric EQ, Input Channel 40']
	const assertValid = () => {
		if (!valid()) throw new Error('Native probe invalidated')
	}
	const session = createProcessingSession(host, log, port, 8, true, true, true)
	let fresh: ReturnType<typeof createProcessingSession> | undefined
	const events = new Map<string, Buffer>(),
		eqLast = new Map<string, Buffer>(),
		eqDirty = new Set<string>()
	let streamFrames = 0,
		firstStream = 0,
		lastStream = 0,
		matchedFrames = 0,
		otherFrames = 0,
		eqEvents = 0,
		gap = false,
		subscriptionError = false
	const event = (e: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => {
		if (e.name === 'AutoMicMixer' && e.parameter === 0x1000 && e.width === 192) {
			const now = Date.now()
			if (!streamFrames) {
				firstStream = now
				log(`DEV150 FIRST STREAM header=${e.header} raw=${e.raw.toString('hex').slice(0, 64)}`)
			}
			lastStream = now
			streamFrames++
			return
		}
		if (e.name && eqNames.includes(e.name) && e.parameter === 0x1000 && e.width === 30) {
			const before = eqLast.get(e.name)
			if (!before || !before.equals(e.raw)) {
				eqDirty.add(e.name)
				eqEvents++
				if (eqEvents <= 20)
					log(
						`DEV150 EQ DIRTY ${e.name} header=${e.header} raw=${e.raw.toString('hex')}; full EQ requires fresh read (first notification conservatively dirty)`,
					)
			}
			eqLast.set(e.name, Buffer.from(e.raw))
			return
		}
		if (e.parameter === 8 && e.width === 0) return
		const k = e.name ? key(e.name, e.parameter) : ''
		if (expected.get(k) === e.width) {
			matchedFrames++
			events.set(k, Buffer.from(e.raw))
			if (matchedFrames <= 60) log(`DEV150 UPDATE ${k} raw=${e.raw.toString('hex')}`)
		} else {
			otherFrames++
			if (otherFrames <= 10) log(`DEV150 OTHER ${e.header}`)
		}
	}
	const read = async (s: typeof session) => {
		const values = new Map<string, Buffer>()
		for (const o of plan)
			for (let i = 0; i < o.fields.length; i += 32) {
				assertValid()
				const fields = o.fields.slice(i, i + 32),
					response = await s.read(o.name, fields)
				assertValid()
				for (const f of fields) {
					const b = response.get(f.parameter)
					if (!b || b.length !== f.width) throw new Error(`Incomplete native probe: ${key(o.name, f.parameter)}`)
					values.set(key(o.name, f.parameter), Buffer.from(b))
				}
			}
		if (s.connections !== 1 || s.fallback) throw new Error('Native probe transport not clean')
		return values
	}
	const cancel = setInterval(() => {
		if (!valid()) {
			session.close()
			fresh?.close()
		}
	}, 50)
	try {
		const t = Date.now(),
			baseline = await read(session),
			baselineMs = Date.now() - t
		log(
			'DEV150 CONTROL MODE request-paired opcode 0008; no post-value controls; continuous AutoMicMixer request unpaired',
		)
		log(`DEV150 BASELINE ${baseline.size}/${total} elapsedMs=${baselineMs}`)
		// EQ event subscriptions may remain silent indefinitely until the console changes.
		// Register AutoMicMixer last so no additional registration can be confused by a late reply.
		try {
			for (const name of eqNames) {
				assertValid()
				await session.subscribeNative(name, { parameter: 0x1000, width: 30 }, event)
			}
			assertValid()
			await session.subscribeNative('AutoMicMixer', { parameter: 0x1000, width: 192 }, event)
			if (showManager) await session.subscribeShowManager(event)
		} catch (e) {
			assertValid()
			subscriptionError = true
			log(
				`DEV150 OPTIONAL SUBSCRIPTION ERROR ${String(e)}; no further registrations; continue observing existing transport`,
			)
		}
		log('DEV150 SUBSCRIPTION SETUP END; no periodic application polling; stream receipt not yet confirmed')
		const start = Date.now(),
			end = start + observeMs
		log(
			`DEV150 OBSERVE START ${observeMs / 1000}s; adjust unused CH38/40 and other monitored settings, then leave stable near end`,
		)
		while (Date.now() < end) {
			assertValid()
			try {
				await session.observeIdle(Math.min(10000, end - Date.now()), valid, event)
				log(
					`DEV150 STATUS elapsedMs=${Date.now() - start} streamFrames=${streamFrames} updates=${matchedFrames} eqEvents=${eqEvents}`,
				)
			} catch (e) {
				assertValid()
				gap = true
				log(`DEV150 MONITORING GAP elapsedMs=${Date.now() - start} ${String(e)}`)
				break
			}
		}
		assertValid()
		const observationMs = Date.now() - start,
			acknowledgements = session.acknowledgements
		session.close()
		log('DEV150 OBSERVE END; hold settings stable for independent comparison')
		fresh = createProcessingSession(host, log, port, 8)
		const ft = Date.now(),
			independent = await read(fresh),
			freshMs = Date.now() - ft
		assertValid()
		let changed = 0,
			idleExact = 0,
			idleMissing = 0,
			idleWrong = 0,
			idleUnchangedMismatch = 0,
			eqRefreshRequired = 0
		for (const [k, ref] of independent) {
			const b = baseline.get(k)!,
				e = events.get(k)
			if (!b.equals(ref)) {
				changed++
				const eq = eqNames.find((n) => k === key(n, 0x1001))
				if (e?.equals(ref)) idleExact++
				else if (eq && eqDirty.has(eq) && !e) eqRefreshRequired++
				else if (!e) idleMissing++
				else idleWrong++
				log(
					`DEV150 CHANGE ${k} ${e?.equals(ref) ? 'EXACT' : eq && eqDirty.has(eq) ? 'EQ_DIRTY_REFRESH_REQUIRED' : e ? 'WRONG' : 'MISSING'}`,
				)
			} else if (e && !e.equals(ref)) {
				idleUnchangedMismatch++
				log(`DEV150 FINAL MISMATCH ${k}`)
			}
		}
		const result = {
			total,
			objects: plan.length,
			baselineMs,
			freshMs,
			observationMs,
			streamFrames,
			streamHz:
				streamFrames > 1 && lastStream > firstStream
					? Math.round(((streamFrames - 1) * 10000) / (lastStream - firstStream)) / 10
					: 0,
			pairedControls: acknowledgements,
			gap,
			subscriptionError,
			matchedFrames,
			otherFrames,
			eqEvents,
			eqDirty: [...eqDirty],
			changed,
			idleExact,
			idleMissing,
			idleWrong,
			idleUnchangedMismatch,
			eqRefreshRequired,
		}
		log(
			`DEV150 RESULT ${gap ? 'MONITORING_GAP' : subscriptionError ? 'SUBSCRIPTION_INCOMPLETE' : !streamFrames ? 'NO_CONTINUOUS_STREAM' : !changed ? 'NO_CHANGED_SAMPLE' : idleExact + eqRefreshRequired === changed && !idleUnchangedMismatch ? 'OBSERVED_OR_DIRTY_SAMPLE_MATCH' : 'IDLE_SAMPLE_INCOMPLETE'} ${JSON.stringify(result)}; independent final read; shadow only; no scene or mixer parameter writes`,
		)
		return result
	} finally {
		clearInterval(cancel)
		session.close()
		fresh?.close()
	}
}
