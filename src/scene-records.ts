/** DEV116: length-prefixed, named scene records; validated against two complete
 * GLD Editor V1.63 Store payloads. The body is deliberately opaque.
 * Record length excludes its own two bytes; name is NUL-terminated ASCII.
 * Never treat successfully parsed records as a verified current-mix snapshot. */
export interface SceneRecord {
	name: string
	offset: number
	body: Buffer
}
export function parseSceneRecords(content: Buffer): SceneRecord[] {
	if (!content.length) throw new Error('Empty scene content')
	const records: SceneRecord[] = [],
		names = new Set<string>()
	for (let offset = 0; offset < content.length;) {
		if (offset + 2 > content.length) throw new Error(`Truncated scene record length at ${offset}`)
		const end = offset + 2 + content.readUInt16BE(offset)
		if (end <= offset + 2 || end > content.length) throw new Error(`Invalid scene record length at ${offset}`)
		const nameStart = offset + 2
		const nul = content.indexOf(0, nameStart)
		if (nul <= nameStart || nul >= end) throw new Error(`Invalid scene record name at ${offset}`)
		const raw = content.subarray(nameStart, nul)
		if (raw.some((b) => b < 0x20 || b > 0x7e)) throw new Error(`Non-ASCII scene record name at ${offset}`)
		const name = raw.toString('ascii')
		if (names.has(name)) throw new Error(`Duplicate scene record ${name}`)
		names.add(name)
		records.push({ name, offset, body: Buffer.from(content.subarray(nul + 1, end)) })
		offset = end
	}
	return records
}
export function serializeSceneRecords(records: readonly SceneRecord[]): Buffer {
	const chunks: Buffer[] = []
	for (const record of records) {
		if (!/^[\x20-\x7e]+$/.test(record.name)) throw new Error('Invalid scene record name')
		const name = Buffer.from(record.name + '\0', 'ascii')
		const size = name.length + record.body.length
		if (size > 65535) throw new Error('Record exceeds UInt16 length')
		const length = Buffer.alloc(2)
		length.writeUInt16BE(size)
		chunks.push(length, name, record.body)
	}
	return Buffer.concat(chunks)
}
export function compareSceneRecords(
	before: readonly SceneRecord[],
	after: readonly SceneRecord[],
): { name: string; beforeBytes: number; afterBytes: number; changedOffsets: number[] }[] {
	if (before.length !== after.length) throw new Error('Scene record count differs; no comparable layout')
	const changes = []
	for (let i = 0; i < before.length; i++) {
		const a = before[i],
			b = after[i]
		if (a.name !== b.name || a.body.length !== b.body.length) throw new Error(`Scene layouts differ at record ${i}`)
		const changedOffsets: number[] = []
		for (let j = 0; j < a.body.length; j++) if (a.body[j] !== b.body[j]) changedOffsets.push(j)
		if (changedOffsets.length)
			changes.push({ name: a.name, beforeBytes: a.body.length, afterBytes: b.body.length, changedOffsets })
	}
	return changes
}

/** DEV117: candidate only; positive finite mapping observed for 0x83DB.
 * Negative finite encoding is a hypothesis, not accepted as verified. */
export function reconstructCh38Candidate(
	records: readonly SceneRecord[],
	raw: number,
): {
	before: number[]
	candidate: number[]
	content: Buffer<ArrayBufferLike>
	changes: { name: string; beforeBytes: number; afterBytes: number; changedOffsets: number[] }[]
	matches: boolean
} {
	if (!Number.isInteger(raw) || raw < 0x4a00 || raw > 0x8a00)
		throw new Error('Unsupported raw fader value; bottom encoding not established')
	if (records.length !== 767 || serializeSceneRecords(records).length !== 64981)
		throw new Error('Unverified scene layout')
	const next = records.map((r) => ({ ...r, body: Buffer.from(r.body) }))
	const a = next.find((r) => r.name === 'Input Mixer'),
		b = next.find((r) => r.name === 'AutoMicMixer')
	if (!a || !b || a.body.length !== 3320 || b.body.length !== 358 || a.offset !== 21888 || b.offset !== 64582)
		throw new Error('Unverified CH38 record layout')
	const before = [a.body.readUInt16BE(2609), b.body.readUInt16BE(336)]
	const candidate = [(raw - 0x8000) & 0xffff, raw]
	a.body.writeUInt16BE(candidate[0], 2609)
	b.body.writeUInt16BE(candidate[1], 336)
	return {
		before,
		candidate,
		content: serializeSceneRecords(next),
		changes: compareSceneRecords(records, next),
		matches: before.every((v, i) => v === candidate[i]),
	}
}

/** DEV138: two observed AutoMicMixer record sizes. The short format has
 * no space for the verified long-format mirror offsets. Keep its entire
 * body opaque; no attempt to infer its internal layout. */
export function inputSceneLayout(records: readonly SceneRecord[]): 'long' | 'short' {
	const a = records.find((r) => r.name === 'Input Mixer'),
		b = records.find((r) => r.name === 'AutoMicMixer')
	if (!a || a.body.length !== 3320 || !b || ![212, 358].includes(b.body.length))
		throw new Error('Unsupported Input Mixer or AutoMicMixer record size')
	if (records.length !== 767) throw new Error('Unsupported scene record count')
	return b.body.length === 358 ? 'long' : 'short'
}

/** DEV118 candidate mapping, supported by all 48 paired saved fields and live startup reads. */
export function reconstructInputFadersCandidate(
	records: readonly SceneRecord[],
	rawByChannel: ReadonlyMap<number, number>,
): {
	fields: { ch: number; raw: number; before: number[]; candidate: number[]; matches: boolean }[]
	content: Buffer<ArrayBufferLike>
	changes: { name: string; beforeBytes: number; afterBytes: number; changedOffsets: number[] }[]
	matches: boolean
} {
	if (rawByChannel.size !== 48) throw new Error('Require 48 fresh input values')
	const layout = inputSceneLayout(records)
	const next = records.map((r) => ({ ...r, body: Buffer.from(r.body) }))
	const a = next.find((r) => r.name === 'Input Mixer')!,
		b = next.find((r) => r.name === 'AutoMicMixer')!
	const fields = []
	for (let ch = 1; ch <= 48; ch++) {
		const raw = rawByChannel.get(ch)
		if (raw === undefined || !Number.isInteger(raw) || (raw !== 0 && (raw < 0x4a00 || raw > 0x8a00)))
			throw new Error(`Unsupported or missing CH${ch} raw=${raw}`)
		const ao = 56 + (ch - 1) * 69,
			bo = 262 + (ch - 1) * 2
		const before = [a.body.readUInt16BE(ao), ...(layout === 'long' ? [b.body.readUInt16BE(bo)] : [])]
		const candidate = raw === 0 ? [0x8001, 0x2000] : [(raw - 0x8000) & 0xffff, raw]
		a.body.writeUInt16BE(candidate[0], ao)
		if (layout === 'long') b.body.writeUInt16BE(candidate[1], bo)
		else candidate.pop()
		fields.push({ ch, raw, before, candidate, matches: before.every((v, i) => v === candidate[i]) })
	}
	return {
		fields,
		content: serializeSceneRecords(next),
		changes: compareSceneRecords(records, next),
		matches: fields.every((f) => f.matches),
	}
}

export function reconstructInputStateCandidate(
	records: readonly SceneRecord[],
	raw: ReadonlyMap<number, number>,
	mutes: ReadonlyMap<number, boolean>,
): {
	fields: { ch: number; raw: number; before: number[]; candidate: number[]; matches: boolean }[]
	muteFields: { ch: number; before: number; candidate: number; matches: boolean }[]
	content: Buffer<ArrayBufferLike>
	changes: { name: string; beforeBytes: number; afterBytes: number; changedOffsets: number[] }[]
	matches: boolean
} {
	if (mutes.size !== 48) throw new Error('Require 48 fresh input mute values')
	const faders = reconstructInputFadersCandidate(records, raw)
	const next = parseSceneRecords(faders.content)
	const a = next.find((r) => r.name === 'Input Mixer')
	if (!a) throw new Error('Missing Input Mixer')
	const muteFields = []
	for (let ch = 1; ch <= 48; ch++) {
		const muted = mutes.get(ch),
			offset = 55 + (ch - 1) * 69
		const before = a.body[offset]
		if (typeof muted !== 'boolean' || (before !== 0 && before !== 1)) throw new Error(`Invalid mute field CH${ch}`)
		const candidate = muted ? 1 : 0
		a.body[offset] = candidate
		muteFields.push({ ch, before, candidate, matches: before === candidate })
	}
	return {
		fields: faders.fields,
		muteFields,
		content: serializeSceneRecords(next),
		changes: compareSceneRecords(records, next),
		matches: faders.matches && muteFields.every((f) => f.matches),
	}
}

/** DEV122: capture-derived candidate fields, NOT a complete current mix.
 * Mute offsets outside input records are provisional pending physical toggles.
 * Mix index values are AH-Net addresses, not ordinal positions in the scene. */
export interface StripField {
	parameter: number
	offset: number
	width: 1 | 2
	label: string
}
export interface StripObject {
	name: string
	bytes: number
	fields: StripField[]
}
export function stripObjects(): StripObject[] {
	const objects: StripObject[] = []
	const f = (parameter: number, offset: number, width: 1 | 2, label: string): StripField => ({
		parameter,
		offset,
		width,
		label,
	})
	objects.push({
		name: 'DCA Levels and Mutes',
		bytes: 66,
		fields: Array.from({ length: 16 }, (_, i) => [
			f(0x1000 + i, 4 + 4 * i, 2, `DCA ${i + 1} level`),
			f(0x1010 + i, 2 + 4 * i, 1, `DCA ${i + 1} mute`),
		]).flat(),
	})
	const mixes = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 13, 14, 16]
	objects.push({
		name: 'Mix Mixer',
		bytes: 559,
		fields: mixes.flatMap((id, i) => {
			const offset = i < 10 ? 32 + 45 * i : 462 + 25 * (i - 10),
				label = id === 5 ? 'SUB (Mix6)' : id === 10 ? 'Main (Mix11)' : `Mix ${id + 1}`
			return [f(0x1280 + id, offset, 2, `${label} level`), f(0x12a8 + id, offset - 1, 1, `${label} mute`)]
		}),
	})
	for (let i = 1; i <= 4; i++) {
		const suffix = String(i).padStart(2, '0')
		objects.push({
			name: `FX Send Mixer ${suffix}`,
			bytes: 44,
			fields: [0, 1].flatMap((j) => [
				f(0x1000 + j, 2 + 21 * j, 2, `FX Send record ${i} slot ${j + 1} level`),
				f(0x1002 + j, 4 + 21 * j, 1, `FX Send record ${i} slot ${j + 1} mute`),
			]),
		})
		objects.push({
			name: `FX Return Mixer ${suffix}`,
			bytes: 284,
			fields: [0, 1, 2, 3].flatMap((j) => [
				f(0x1080 + j, 56 + 69 * j, 2, `FX Return record ${i} slot ${j + 1} level`),
				f(0x108c + j, 55 + 69 * j, 1, `FX Return record ${i} slot ${j + 1} mute`),
			]),
		})
	}
	return objects
}
export function reconstructStripCandidates(
	records: readonly SceneRecord[],
	values: ReadonlyMap<string, ReadonlyMap<number, number>>,
): {
	fields: {
		object: string
		label: string
		parameter: number
		offset: number
		width: number
		raw?: number
		before?: number
		candidate?: number
		matches?: boolean
		error?: string
	}[]
	content: Buffer<ArrayBufferLike>
	changes: { name: string; beforeBytes: number; afterBytes: number; changedOffsets: number[] }[]
	complete: boolean
	matches: boolean
} {
	inputSceneLayout(records)
	const next = records.map((r) => ({ ...r, body: Buffer.from(r.body) }))
	const fields: {
		object: string
		label: string
		parameter: number
		offset: number
		width: number
		raw?: number
		before?: number
		candidate?: number
		matches?: boolean
		error?: string
	}[] = []
	for (const object of stripObjects()) {
		const rec = next.find((r) => r.name === object.name)
		for (const field of object.fields) {
			const raw = values.get(object.name)?.get(field.parameter)
			const base = { object: object.name, ...field, raw }
			if (!rec || rec.body.length !== object.bytes) {
				fields.push({ ...base, error: 'record layout mismatch' })
				continue
			}
			const before = field.width === 2 ? rec.body.readUInt16BE(field.offset) : rec.body[field.offset]
			if (
				raw === undefined ||
				!Number.isInteger(raw) ||
				(field.width === 1 ? raw !== 0 && raw !== 1 : raw < 0 || raw > 0x8a00) ||
				(field.width === 1 && before !== 0 && before !== 1)
			) {
				fields.push({ ...base, before, error: 'missing/unsupported value' })
				continue
			}
			const candidate = field.width === 1 ? raw : raw === 0 ? 0x8001 : (raw - 0x8000) & 0xffff
			if (field.width === 2) rec.body.writeUInt16BE(candidate, field.offset)
			else rec.body[field.offset] = candidate
			fields.push({ ...base, before, candidate, matches: before === candidate })
		}
	}
	return {
		fields,
		content: serializeSceneRecords(next),
		changes: compareSceneRecords(records, next),
		complete: fields.every((f) => !f.error),
		matches: fields.every((f) => f.matches === true),
	}
}
