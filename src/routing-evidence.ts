import type { SceneRecord } from './scene-records.js'

/** Captured Input Mixer query banks. These are observations, not scene-write mappings. */
export function routingEvidenceFields(channels: readonly number[]): { parameter: number; width: number }[] {
	if (
		channels.length < 1 ||
		channels.length > 4 ||
		new Set(channels).size !== channels.length ||
		channels.some((ch) => !Number.isInteger(ch) || ch < 1 || ch > 48)
	)
		throw new Error('Select 1–4 distinct input channels (1–48)')
	const fields = new Map<number, number>()
	for (const ch of channels) {
		const i = ch - 1
		for (const base of [0x1630, 0x1660, 0x16f0, 0x3670, 0x36a0]) fields.set(base + i, 1)
		fields.set(0x16c0 + i, 2)
		for (const base of [0x1720, 0x1cc0, 0x2260])
			for (let slot = 0; slot < 29; slot++) fields.set(base + slot * 48 + i, 1)
		for (let slot = 0; slot < 30; slot++) fields.set(0x2800 + i * 30 + slot, 2)
	}
	return [...fields].map(([parameter, width]) => ({ parameter, width }))
}
const allowed = new Map(
	Array.from({ length: 12 }, (_, i) => routingEvidenceFields([i * 4 + 1, i * 4 + 2, i * 4 + 3, i * 4 + 4]))
		.flat()
		.map((f) => [f.parameter, f.width]),
)
export function routingEvidenceReadAllowed(name: string, parameter: number, width: number): boolean {
	return name === 'Input Mixer' && allowed.get(parameter) === width
}
export function parseEvidenceChannels(text: string): number[] {
	if (!/^\s*\d+(\s*,\s*\d+){0,3}\s*$/.test(text)) throw new Error('Enter 1–4 comma-separated channels')
	const channels = text.split(',').map(Number)
	routingEvidenceFields(channels)
	return channels
}
export function routingEvidenceReport(
	baseline: readonly SceneRecord[],
	reference: readonly SceneRecord[],
	channels: readonly number[],
	values: ReadonlyMap<number, Buffer>,
): {
	rows: {
		channel: number
		before: string
		editor: string
		changedOffsets: number[]
		parameters: { parameter: string; raw: string | null }[]
	}[]
	requested: number
	received: number
	missing: number
} {
	const fields = routingEvidenceFields(channels)
	const before = baseline.find((r) => r.name === 'Input Mixer'),
		after = reference.find((r) => r.name === 'Input Mixer')
	if (!before || !after || before.body.length !== 3320 || after.body.length !== 3320)
		throw new Error('Incompatible Input Mixer record')
	const rows = channels.map((ch) => {
		const start = 8 + (ch - 1) * 69
		const a = before.body.subarray(start, start + 69),
			b = after.body.subarray(start, start + 69)
		return {
			channel: ch,
			before: a.toString('hex'),
			editor: b.toString('hex'),
			changedOffsets: Array.from({ length: 69 }, (_, i) => i).filter((i) => a[i] !== b[i]),
			parameters: routingEvidenceFields([ch]).map((f) => ({
				parameter: f.parameter.toString(16).padStart(4, '0'),
				raw: values.get(f.parameter)?.length === f.width ? values.get(f.parameter)!.toString('hex') : null,
			})),
		}
	})
	const missing = fields.filter((f) => values.get(f.parameter)?.length !== f.width).length
	return { rows, requested: fields.length, received: fields.length - missing, missing }
}

/** Read-only retry with fresh transport supplied by caller; never retry writes. */
export async function readEvidenceScene<T>(
	label: string,
	read: () => Promise<T>,
	valid: () => boolean,
	log: (m: string) => void,
	pause: (ms: number) => Promise<void> = async (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
	for (let attempt = 1; attempt <= 3; attempt++) {
		if (!valid()) throw new Error('Diagnostic invalidated')
		log(`DEV158 SCENE ${label} START attempt=${attempt}/3`)
		try {
			const result = await read()
			if (!valid()) throw new Error('Diagnostic invalidated')
			log(`DEV158 SCENE ${label} OK attempt=${attempt}/3`)
			return result
		} catch (e) {
			if (!valid()) throw e
			log(`DEV158 SCENE ${label} FAILED attempt=${attempt}/3 ${String(e)}`)
			if (attempt === 3) throw new Error(`Saved scene retrieval ${label}: ${String(e)}`, { cause: e })
			await pause(attempt * 750)
		}
	}
	throw new Error('Scene retry exhausted')
}
export async function collectEvidence(
	fields: readonly { parameter: number; width: number }[],
	read: (fields: readonly { parameter: number; width: number }[]) => Promise<Map<number, Buffer>>,
	valid: () => boolean,
	log: (m: string) => void,
): Promise<{ values: Map<number, Buffer<ArrayBufferLike>>; attempts: number }> {
	const values = new Map<number, Buffer>()
	let failures = 0,
		attempts = 0
	for (let i = 0; i < fields.length; i += 8) {
		if (!valid()) throw new Error('Diagnostic invalidated')
		const group = fields.slice(i, i + 8)
		for (let attempt = 1; attempt <= 2; attempt++) {
			if (!valid()) throw new Error('Diagnostic invalidated')
			const pending = group.filter((f) => !values.has(f.parameter))
			if (!pending.length) break
			log(`DEV158 LIVE READ attempt=${attempt} params=${pending.map((f) => f.parameter.toString(16)).join(',')}`)
			attempts++
			try {
				const reply = await read(pending)
				if (!valid()) throw new Error('Diagnostic invalidated')
				for (const f of pending) {
					const b = reply.get(f.parameter)
					if (b?.length === f.width) values.set(f.parameter, Buffer.from(b))
				}
			} catch (e) {
				if (!valid()) throw e
				log(`DEV158 LIVE ERROR ${String(e)}`)
			}
		}
		const missing = group.filter((f) => !values.has(f.parameter))
		if (missing.length) {
			failures++
			log(`DEV158 LIVE MISSING ${missing.map((f) => f.parameter.toString(16)).join(',')}`)
		} else failures = 0
		if (failures >= 3) {
			log('DEV158 LIVE CIRCUIT BREAKER: three consecutive incomplete groups')
			break
		}
	}
	return { values, attempts }
}
