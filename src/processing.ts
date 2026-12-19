import { type SceneRecord, compareSceneRecords } from './scene-records.js'
export type ProcessingField = {
	parameter: number
	width: number
	offset: number
	mode: 'direct' | 'bias' | 'peq' | 'hpf' | 'scf' | 'observe' | 'name' | 'low8' | 'level' | 'geq' | 'fxblock'
}
export type ProcessingObject = { name: string; bytes: number; fields: ProcessingField[]; family: string }
const f = (
	parameter: number,
	width: number,
	offset: number,
	mode: ProcessingField['mode'] = 'direct',
): ProcessingField => ({ parameter, width, offset, mode })
/** Capture-derived, diagnostic only. Unknown/derived bytes are NOT reconstructed. */
export function processingObjects(channels: readonly number[]): ProcessingObject[] {
	const result: ProcessingObject[] = []
	for (const ch of channels) {
		if (!Number.isInteger(ch) || ch < 1 || ch > 48) throw new Error('Invalid channel')
		const n = String(ch).padStart(2, '0')
		const add = (name: string, bytes: number, family: string, fields: ProcessingField[]) =>
			result.push({ name: name + n, bytes, family, fields })
		add('Delay, Input Channel ', 5, 'Delay', [f(0x1000, 2, 2), f(0x1001, 1, 4)])
		add('Digital Attenuator Input Channel ', 6, 'Trim', [f(0x1000, 2, 2, 'bias'), f(0x1001, 1, 4), f(0x1002, 1, 5)])
		add('Direct Output, Input Channel ', 4, 'Direct output', [f(0x1001, 2, 2, 'bias')])
		add('Gate, Input Channel ', 25, 'Gate', [
			f(0x1000, 2, 2, 'bias'),
			f(0x1003, 2, 4, 'bias'),
			f(0x1002, 2, 6),
			f(0x1004, 2, 12),
			f(0x1001, 2, 18),
			f(0x1005, 1, 24),
		])
		add('Compressor, Input Channel ', 32, 'Compressor', [
			f(0x1007, 1, 2),
			f(0x1000, 2, 8, 'bias'),
			f(0x1003, 2, 10),
			f(0x1002, 2, 16),
			f(0x1006, 2, 18, 'bias'),
			f(0x1001, 1, 20),
			f(0x1004, 2, 21),
			f(0x1008, 1, -1, 'observe'),
			f(0x1009, 2, -1, 'observe'),
			f(0x100a, 2, -1, 'observe'),
			f(0x100b, 1, -1, 'observe'),
		])
		add('Parametric EQ, Input Channel ', 95, 'PEQ', [f(0x1001, 113, 2, 'peq'), f(0x1002, 1, -1, 'observe')])
		add('Highpass Filter Input Channel ', 36, 'HPF', [f(0x1000, 44, 2, 'hpf')])
		add('SCF Gate, Input Channel ', 49, 'Gate sidechain', [f(0x1001, 57, 2, 'scf'), f(0x1002, 1, -1, 'observe')])
		add('SCF Comp, Input Channel ', 49, 'Compressor sidechain', [f(0x1001, 57, 2, 'scf'), f(0x1002, 1, -1, 'observe')])
		add('Insert, Input Channel ', 4, 'Insert', [f(0x1001, 1, 2), f(0x1002, 1, 3)])
		// Socket number is not necessarily the input channel's patch assignment.
		add('Remote Dsnake Analogue Input, Number ', 6, 'Remote preamp socket', [
			f(0x1001, 2, 2, 'bias'),
			f(0x1002, 1, 5),
			f(0x1003, 1, 4),
		])
		if (ch <= 4)
			add('Surface Analogue Input, Number ', 6, 'Surface preamp socket', [
				f(0x1001, 2, 2, 'bias'),
				f(0x1002, 1, -1, 'observe'),
				f(0x1003, 1, -1, 'observe'),
			])
	}
	// Captured routing-related raw parameters. No guessed scene offsets.
	result.push({
		name: 'Input Mixer',
		bytes: 3320,
		family: 'Routing observation',
		fields: channels.flatMap((ch) => [
			f(0x1630 + ch - 1, 1, -1, 'observe'),
			f(0x1660 + ch - 1, 1, -1, 'observe'),
			f(0x16c0 + ch - 1, 2, -1, 'observe'),
			f(0x16f0 + ch - 1, 1, -1, 'observe'),
		]),
	})
	return result
}
export function encodeProcessing(field: ProcessingField, raw: Buffer): Buffer | undefined {
	if (raw.length !== field.width) throw new Error('Unexpected response length')
	if (field.mode === 'observe') return undefined
	if (field.mode === 'fxblock') return Buffer.from(raw.subarray(1))
	if (field.mode === 'geq') {
		const chunks: Buffer[] = []
		for (let i = 2; i < 618; i += 22) {
			chunks.push(raw.subarray(i, i + 2))
			for (let j = i + 2; j < i + 22; j += 4) {
				if (raw[j] !== (raw[j + 1] & 128 ? 255 : 0)) throw new Error('Invalid GEQ coefficient sign extension')
				chunks.push(raw.subarray(j + 1, j + 4))
			}
		}
		return Buffer.concat(chunks)
	}
	if (field.mode === 'direct') return Buffer.from(raw)
	if (field.mode === 'name') {
		const out = Buffer.alloc(9)
		const z = raw.indexOf(0)
		raw.copy(out, 0, 0, z < 0 ? raw.length : z)
		return out
	}
	if (field.mode === 'low8') {
		if (raw[0] !== 0) throw new Error('Nonzero high byte')
		return Buffer.from(raw.subarray(1))
	}
	if (field.mode === 'level') {
		const n = raw.readUInt16BE()
		if (n !== 0 && n > 0x8a00) throw new Error('Unsupported level')
		const out = Buffer.alloc(2)
		out.writeUInt16BE(n === 0 ? 0x8001 : (n - 0x8000) & 0xffff)
		return out
	}
	if (field.mode === 'bias') {
		const out = Buffer.alloc(2)
		out.writeUInt16BE((raw.readUInt16BE(0) - 0x8000) & 0xffff)
		return out
	}
	const groups = field.mode === 'peq' ? 4 : field.mode === 'scf' ? 2 : 1,
		coefficients = field.mode === 'hpf' ? 10 : 5,
		stride = field.mode === 'hpf' ? 40 : 28
	const chunks: Buffer[] = []
	for (let i = 0; i < groups; i++) {
		for (let j = 0; j < coefficients; j++) {
			const at = i * stride + j * 4
			const sign = raw[at + 1] & 0x80 ? 0xff : 0
			if (raw[at] !== sign) throw new Error('Invalid signed 24-bit coefficient extension')
			chunks.push(raw.subarray(at + 1, at + 4))
		}
		chunks.push(raw.subarray(i * stride + coefficients * 4, (i + 1) * stride))
	}
	chunks.push(raw.subarray(groups * stride))
	return Buffer.concat(chunks)
}
export function processingReadAllowed(name: string, parameter: number, width: number): boolean {
	return processingObjects(Array.from({ length: 48 }, (_, i) => i + 1)).some(
		(o) => o.name === name && o.fields.some((f) => f.parameter === parameter && f.width === width),
	)
}
export function auditProcessing(
	records: readonly SceneRecord[],
	objects: readonly ProcessingObject[],
	values: ReadonlyMap<string, ReadonlyMap<number, Buffer>>,
): {
	records: { body: Buffer<ArrayBuffer>; name: string; offset: number }[]
	fields: {
		name: string
		family: string
		parameter: number
		offset: number
		raw?: string
		before?: string
		candidate?: string
		status: 'MATCH' | 'DIFF' | 'OBSERVED' | 'UNKNOWN'
		error?: string
	}[]
	changes: { name: string; beforeBytes: number; afterBytes: number; changedOffsets: number[] }[]
	covered: Map<string, Set<number>>
	bodyBytes: number
} {
	const next = records.map((r) => ({ ...r, body: Buffer.from(r.body) }))
	const fields: {
		name: string
		family: string
		parameter: number
		offset: number
		raw?: string
		before?: string
		candidate?: string
		status: 'MATCH' | 'DIFF' | 'OBSERVED' | 'UNKNOWN'
		error?: string
	}[] = []
	const covered = new Map<string, Set<number>>()
	for (const o of objects) {
		const rec = next.find((r) => r.name === o.name)
		for (const f of o.fields) {
			const base = { name: o.name, family: o.family, parameter: f.parameter, offset: f.offset }
			const raw = values.get(o.name)?.get(f.parameter)
			try {
				if (!rec || rec.body.length !== o.bytes) throw new Error('Layout mismatch')
				if (!raw) throw new Error('No matching response')
				let candidate = encodeProcessing(f, raw)
				if (!candidate) {
					fields.push({ ...base, raw: raw.toString('hex'), status: 'OBSERVED' })
					continue
				}
				if (f.offset < 2 || f.offset + candidate.length > rec.body.length) throw new Error('Offset out of bounds')
				const prior = rec.body.subarray(f.offset, f.offset + candidate.length)
				if (f.mode === 'name') {
					const end = (b: Buffer) => {
						const z = b.indexOf(0)
						return z < 0 ? b.length : z
					}
					const liveEnd = end(raw),
						savedEnd = end(prior)
					if (raw.subarray(0, liveEnd).equals(prior.subarray(0, savedEnd))) candidate = Buffer.from(prior)
					else {
						candidate = Buffer.from(prior)
						raw.copy(candidate, 0, 0, Math.min(raw.length, liveEnd + 1))
					}
				}
				if (f.mode === 'fxblock') {
					if (raw[0] !== rec.body[1]) throw new Error('FX layout changed')
					const live = candidate.subarray(2, 21),
						saved = prior.subarray(2, 21)
					const z = live.indexOf(0),
						sz = saved.indexOf(0)
					if (live.subarray(0, z < 0 ? 19 : z).equals(saved.subarray(0, sz < 0 ? 19 : sz))) saved.copy(candidate, 2)
					else if (z >= 0) saved.copy(candidate, 2 + z + 1, z + 1)
				}
				const before = prior.toString('hex')
				const hex = candidate.toString('hex')
				candidate.copy(rec.body, f.offset)
				let set = covered.get(o.name)
				if (!set) {
					set = new Set()
					covered.set(o.name, set)
				}
				for (let i = 0; i < candidate.length; i++) set.add(f.offset + i)
				fields.push({
					...base,
					raw: raw.toString('hex'),
					before,
					candidate: hex,
					status: before === hex ? 'MATCH' : 'DIFF',
				})
			} catch (e) {
				fields.push({ ...base, raw: raw?.toString('hex'), status: 'UNKNOWN', error: String(e) })
			}
		}
	}
	const changes = compareSceneRecords(records, next)
	return { records: next, fields, changes, covered, bodyBytes: records.reduce((n, r) => n + r.body.length, 0) }
}

/** Bounded object-level retries; keep successful fields and never repeat them. */
export async function readProcessingWithRecovery(
	objects: readonly ProcessingObject[],
	read: (object: ProcessingObject, fields: readonly ProcessingField[]) => Promise<Map<number, Buffer>>,
	valid: () => boolean,
	log: (message: string) => void,
	pause: (ms: number) => Promise<void> = async (ms) => new Promise((r) => setTimeout(r, ms)),
	pacing = { regular: 180, periodic: 1800 },
): Promise<{
	values: Map<string, Map<number, Buffer<ArrayBufferLike>>>
	attempts: number
	retries: number
	incomplete: number
	halted: boolean
}> {
	const values = new Map<string, Map<number, Buffer>>()
	let attempts = 0,
		retries = 0,
		incomplete = 0,
		consecutive = 0,
		halted = false
	for (const object of objects) {
		if (!valid()) throw new Error('Diagnostic invalidated')
		const got = new Map<number, Buffer>()
		values.set(object.name, got)
		for (let attempt = 0; attempt < 3; attempt++) {
			if (attempt) {
				retries++
				await pause(attempt === 1 ? 1500 : 3500)
			} else if (attempts) await pause(attempts % 10 === 0 ? pacing.periodic : pacing.regular)
			if (!valid()) throw new Error('Diagnostic invalidated')
			const pending = object.fields.filter((f) => !got.has(f.parameter))
			attempts++
			try {
				const reply = await read(object, pending)
				for (const f of pending) {
					const raw = reply.get(f.parameter)
					if (raw?.length === f.width) got.set(f.parameter, raw)
				}
			} catch (e) {
				log(`DEV124 OBJECT ERROR ${object.name} attempt=${attempt + 1}/3 ${String(e)}`)
			}
			if (!valid()) throw new Error('Diagnostic invalidated')
			if (got.size === object.fields.length) break
			log(`DEV124 OBJECT PARTIAL ${object.name} attempt=${attempt + 1}/3 matched=${got.size}/${object.fields.length}`)
		}
		if (got.size !== object.fields.length) {
			incomplete++
			consecutive++
			if (consecutive >= 2) {
				halted = true
				log('DEV124 circuit breaker: two incomplete objects; remaining objects not attempted')
				break
			}
		} else consecutive = 0
	}
	return { values, attempts, retries, incomplete, halted }
}
