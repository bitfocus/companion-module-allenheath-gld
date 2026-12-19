import { outputSnapshotObjects } from './output-snapshot.js'
import { processingObjects, auditProcessing, type ProcessingObject, type ProcessingField } from './processing.js'
import {
	stripObjects,
	inputSceneLayout,
	reconstructInputStateCandidate,
	reconstructStripCandidates,
	parseSceneRecords,
	compareSceneRecords,
	type SceneRecord,
} from './scene-records.js'

// DEV128: capture-derived candidates, never transmitted as scene writes.
function expandedProcessingObjects(): ProcessingObject[] {
	const objects = processingObjects(Array.from({ length: 48 }, (_, i) => i + 1))
	const f = (
		parameter: number,
		width: number,
		offset: number,
		mode: ProcessingField['mode'] = 'direct',
	): ProcessingField => ({ parameter, width, offset, mode })
	const mixer = objects.find((o) => o.name === 'Input Mixer')!
	for (let i = 0; i < 48; i++) {
		// DEV159: slot 10 matches 46 captured channels (21 distinct levels).
		// Slot 11 is a possible alias; 6–8 remain unmapped (constant capture values).
		for (const slot of [0, 1, 2, 3, 4, 5, 9, 10])
			mixer.fields.push(f(0x2800 + i * 30 + slot, 2, 8 + i * 69 + 2 + slot * 4, 'level'))
		for (const [base, offset, mode] of [
			[0x1630, 45, 'direct'],
			[0x16c0, 50, 'low8'],
		] as const) {
			const old = mixer.fields.find((x) => x.parameter === base + i)!
			old.offset = 8 + i * 69 + offset
			old.mode = mode
		}
		// Adjacent routing flags are deliberately left as observations.
		for (const base of [0x3670, 0x36a0]) mixer.fields.push(f(base + i, 1, -1, 'observe'))
	}
	// Captured assignment-related responses, deliberately not mapped to scene offsets.
	for (const base of [0x1720, 0x1750])
		for (let i = 0; i < 48; i++)
			if (!mixer.fields.some((x) => x.parameter === base + i)) mixer.fields.push(f(base + i, 1, -1, 'observe'))
	const managers: [string, number][] = [
		['Input', 48],
		['Mono Group', 30],
		['Stereo Group', 15],
		['Mono Aux', 30],
		['Stereo Aux', 15],
		['Mono FX Send', 8],
		['Stereo FX Send', 8],
		['Main', 3],
		['Mono Matrix', 20],
		['Stereo Matrix', 10],
		['FX Return', 8],
		['DCA', 16],
		['Monitor', 2],
	]
	for (const [n, count] of managers)
		objects.push({
			name: n + ' Channel Name Colour Manager',
			bytes: 2 + count * 10,
			family: 'Name and colour',
			fields: Array.from({ length: count }, (_, i) => [
				f(0x1000 + i, 9, 2 + i * 9, 'name'),
				f(0x1000 + count + i, 1, 2 + count * 9 + i),
			]).flat(),
		})
	for (let i = 1; i <= 8; i++)
		for (const side of ['Left', 'Right'])
			objects.push({
				name: `Parametric EQ, FX Return ${String(i).padStart(2, '0')} ${side}`,
				bytes: 95,
				family: 'FX return PEQ',
				fields: [f(0x1001, 113, 2, 'peq'), f(0x1002, 1, -1, 'observe')],
			})
	objects.push({
		name: 'Channel Ganging',
		bytes: 178,
		family: 'Ganging',
		fields: Array.from({ length: 8 }, (_, i) => f(0x1000 + i, 22, 2 + i * 22)),
	})
	return [...objects, ...outputSnapshotObjects]
}
/** All currently mapped input, strip and processing targets. Not a complete scene. */
export function fullSnapshotObjects(): ProcessingObject[] {
	const objects = expandedProcessingObjects()
	const mixer = objects.find((o) => o.name === 'Input Mixer')!
	// Shared named-object read uses the same captured parameters as the fixed-object fader reader.
	mixer.fields.unshift(
		...Array.from({ length: 48 }, (_, i) => [
			{ parameter: 0x1600 + i, width: 2, offset: -1, mode: 'observe' as const },
			{ parameter: 0x1690 + i, width: 1, offset: -1, mode: 'observe' as const },
		]).flat(),
	)
	return [
		...objects,
		...stripObjects().map((o) => ({
			name: o.name,
			bytes: o.bytes,
			family: 'Strip state',
			fields: o.fields.map((f) => ({
				parameter: f.parameter,
				width: f.width,
				offset: f.offset,
				mode: 'observe' as const,
			})),
		})),
	]
}
/** Routine Store reads only fields that actually contribute to scene reconstruction.
 * Input/strip reads are retained explicitly despite their internal observe tag. */
export function storeSnapshotObjects(): ProcessingObject[] {
	const objects = fullSnapshotObjects()
	return objects
		.map((o) => ({
			...o,
			fields: o.fields.filter(
				(f) =>
					o.family === 'Strip state' ||
					f.mode !== 'observe' ||
					(o.name === 'Input Mixer' &&
						((f.parameter >= 0x1600 && f.parameter < 0x1630) || (f.parameter >= 0x1690 && f.parameter < 0x16c0))),
			),
		}))
		.filter((o) => o.fields.length > 0)
}
const allowed = new Map(
	fullSnapshotObjects().map((o) => [o.name, new Map(o.fields.map((f) => [f.parameter, f.width]))]),
)
export function fullSnapshotReadAllowed(name: string, parameter: number, width: number): boolean {
	return allowed.get(name)?.get(parameter) === width
}

/** Validate every named mapped record before opening the expensive live session. */
export function validateFullSnapshotLayout(records: readonly SceneRecord[]): 'long' | 'short' {
	const layout = inputSceneLayout(records),
		byName = new Map(records.map((r) => [r.name, r]))
	if (byName.size !== records.length) throw new Error('Duplicate scene record')
	for (const o of fullSnapshotObjects()) {
		const r = byName.get(o.name)
		if (!r || r.body.length !== o.bytes)
			throw new Error(`Incompatible record ${o.name}: expected ${o.bytes}, got ${r?.body.length ?? 'missing'}`)
	}
	const a = byName.get('Input Mixer')!,
		b = byName.get('AutoMicMixer')!
	for (let i = 0; i < 48; i++) {
		const m = a.body[55 + i * 69]
		if (m !== 0 && m !== 1) throw new Error(`Invalid saved mute CH${i + 1}`)
		if (layout === 'long' && b.body[214 + i] !== m)
			throw new Error(`AutoMicMixer mute mirror baseline mismatch CH${i + 1}`)
	}
	return layout
}

// DEV175: Store requires a fresh confirmation of the empirically observed
// bottom band before normalizing to the verified saved-scene -inf encoding.
// Never widen the finite range or guess values in the unmeasured gap.
export async function confirmStoreInputLevels(
	values: Map<string, Map<number, Buffer>>,
	read: (fields: { parameter: number; width: number }[]) => Promise<ReadonlyMap<number, Buffer>>,
	valid: () => boolean,
	log: (message: string) => void,
): Promise<void> {
	const mixer = values.get('Input Mixer')
	const raw = (v: Buffer | undefined) => (v?.length === 2 ? v.readUInt16BE() : undefined)
	const finite = (n: number | undefined) => n !== undefined && n >= 0x4a00 && n <= 0x8a00
	const bottom = (n: number | undefined) => n !== undefined && n <= 0x26aa
	const describe = (n: number | undefined) =>
		n === undefined ? 'missing/invalid width' : '0x' + n.toString(16).padStart(4, '0')
	const pending = Array.from({ length: 48 }, (_, i) => ({ parameter: 0x1600 + i, width: 2 })).filter((f) => {
		const n = raw(mixer?.get(f.parameter))
		return n !== 0 && !finite(n)
	})
	if (!pending.length) return
	if (!mixer || !valid()) throw new Error('DEV175 input confirmation invalidated; NO WRITE SENT')
	for (const f of pending)
		log(`DEV175 INPUT RETRY CH${f.parameter - 0x1600 + 1} first=${describe(raw(mixer.get(f.parameter)))}`)
	const updates = new Map<number, Buffer>()
	for (let offset = 0; offset < pending.length; offset += 32) {
		const batch = pending.slice(offset, offset + 32)
		if (!valid()) throw new Error('DEV175 input confirmation invalidated; NO WRITE SENT')
		const fresh = await read(batch)
		if (!valid()) throw new Error('DEV175 input confirmation invalidated; NO WRITE SENT')
		for (const f of batch) {
			const before = raw(mixer.get(f.parameter)),
				after = raw(fresh.get(f.parameter)),
				ch = f.parameter - 0x1600 + 1
			if (bottom(before) && bottom(after)) {
				updates.set(f.parameter, Buffer.alloc(2))
				log(
					`DEV175 INPUT CONFIRMED BOTTOM CH${ch} ${describe(before)} -> ${describe(after)}; normalized to verified -inf encoding`,
				)
			} else if (!bottom(before) && (after === 0 || finite(after))) {
				updates.set(f.parameter, Buffer.from(fresh.get(f.parameter)!))
				log(`DEV175 INPUT RECOVERED CH${ch} ${describe(before)} -> ${describe(after)}`)
			} else
				throw new Error(
					`DEV175 CH${ch} input value not confirmed: ${describe(before)} -> ${describe(after)}; NO WRITE SENT`,
				)
		}
	}
	if (!valid()) throw new Error('DEV175 input confirmation invalidated; NO WRITE SENT')
	for (const [p, v] of updates) mixer.set(p, v)
}

export function auditFullSnapshot(
	records: readonly SceneRecord[],
	values: ReadonlyMap<string, ReadonlyMap<number, Buffer>>,
	includeObservations = true,
): {
	input:
		| {
				fields: { ch: number; raw: number; before: number[]; candidate: number[]; matches: boolean }[]
				muteFields: { ch: number; before: number; candidate: number; matches: boolean }[]
				content: Buffer<ArrayBufferLike>
				changes: { name: string; beforeBytes: number; afterBytes: number; changedOffsets: number[] }[]
				matches: boolean
		  }
		| undefined
	inputError: string | undefined
	inputRead: number
	muteRead: number
	strips: {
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
	}
	processing: {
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
	}
	counts: {
		inputMatch: number
		inputDiff: number
		inputUnknown: number
		stripMatch: number
		stripDiff: number
		stripUnknown: number
		processingMatch: number
		processingDiff: number
		processingUnknown: number
		observed: number
		observationUnknown: number
	}
	covered: Map<string, Set<number>>
	changes: { name: string; beforeBytes: number; afterBytes: number; changedOffsets: number[] }[]
	bodyBytes: number
} {
	const layout = inputSceneLayout(records)
	const inputRaw = new Map<number, number>(),
		inputMutes = new Map<number, boolean>()
	const mixer = values.get('Input Mixer')
	for (let i = 0; i < 48; i++) {
		const f = mixer?.get(0x1600 + i),
			m = mixer?.get(0x1690 + i)
		if (f?.length === 2) {
			const raw = f.readUInt16BE()
			if (raw === 0 || (raw >= 0x4a00 && raw <= 0x8a00)) inputRaw.set(i + 1, raw)
		}
		if (m?.length === 1 && (m[0] === 0 || m[0] === 1)) inputMutes.set(i + 1, !!m[0])
	}
	let next = records,
		inputError: string | undefined,
		input: ReturnType<typeof reconstructInputStateCandidate> | undefined
	try {
		input = reconstructInputStateCandidate(next, inputRaw, inputMutes)
		next =
			layout === 'long'
				? reconstructAutoMicMutes(records, parseSceneRecords(input.content), inputMutes)
				: parseSceneRecords(input.content)
	} catch (e) {
		input = undefined
		next = records
		inputError = String(e)
	}
	const stripValues = new Map<string, Map<number, number>>()
	for (const o of stripObjects()) {
		const v = new Map<number, number>()
		for (const f of o.fields) {
			const raw = values.get(o.name)?.get(f.parameter)
			if (raw?.length === f.width) v.set(f.parameter, raw.readUIntBE(0, f.width))
		}
		stripValues.set(o.name, v)
	}
	const strips = reconstructStripCandidates(next, stripValues)
	next = parseSceneRecords(strips.content)
	const processing = auditProcessing(
		next,
		expandedProcessingObjects().map((o) => ({
			...o,
			fields: includeObservations ? o.fields : o.fields.filter((f) => f.mode !== 'observe'),
		})),
		values,
	)
	next = processing.records
	const covered = new Map(processing.covered)
	const cover = (n: string, offset: number, width: number) => {
		let s = covered.get(n)
		if (!s) {
			s = new Set()
			covered.set(n, s)
		}
		for (let i = 0; i < width; i++) s.add(offset + i)
	}
	if (input)
		for (let i = 0; i < 48; i++) {
			cover('Input Mixer', 55 + i * 69, 3)
			if (layout === 'long') {
				cover('AutoMicMixer', 262 + i * 2, 2)
				cover('AutoMicMixer', 214 + i, 1)
			}
		}
	for (const f of strips.fields) if (!f.error) cover(f.object, f.offset, f.width)
	const counts = {
		inputMatch: input ? [...input.fields, ...input.muteFields].filter((f) => f.matches).length : 0,
		inputDiff: input ? [...input.fields, ...input.muteFields].filter((f) => !f.matches).length : 0,
		inputUnknown: input ? 0 : 96,
		stripMatch: strips.fields.filter((f) => f.matches).length,
		stripDiff: strips.fields.filter((f) => f.matches === false).length,
		stripUnknown: strips.fields.filter((f) => f.error).length,
		processingMatch: processing.fields.filter((f) => f.status === 'MATCH').length,
		processingDiff: processing.fields.filter((f) => f.status === 'DIFF').length,
		processingUnknown: processing.fields.filter((f) => f.status === 'UNKNOWN' && f.offset >= 0).length,
		observed: processing.fields.filter((f) => f.status === 'OBSERVED').length,
		observationUnknown: processing.fields.filter((f) => f.status === 'UNKNOWN' && f.offset < 0).length,
	}
	return {
		input,
		inputError,
		inputRead: inputRaw.size,
		muteRead: inputMutes.size,
		strips,
		processing,
		counts,
		covered,
		changes: compareSceneRecords(records, next),
		bodyBytes: records.reduce((n, r) => n + r.body.length, 0),
	}
}

/** Compare predicted live state with an independently stored Editor scene.
 * Unchanged uncovered bytes are NOT proven static. No mutation of inputs. */
export function compareEditorOracle(
	reference: readonly SceneRecord[],
	candidate: readonly SceneRecord[],
	oracle: readonly SceneRecord[],
	covered: ReadonlyMap<string, ReadonlySet<number>>,
): {
	counts: {
		editorChanged: number
		predictedChanged: number
		matchedChanges: number
		coveredMismatch: number
		uncoveredMismatch: number
		unchangedUncovered: number
	}
	details: { name: string; offset: number; reference: number; candidate: number; editor: number; mapped: boolean }[]
} {
	compareSceneRecords(reference, candidate)
	compareSceneRecords(reference, oracle)
	const counts = {
		editorChanged: 0,
		predictedChanged: 0,
		matchedChanges: 0,
		coveredMismatch: 0,
		uncoveredMismatch: 0,
		unchangedUncovered: 0,
	}
	const details: {
		name: string
		offset: number
		reference: number
		candidate: number
		editor: number
		mapped: boolean
	}[] = []
	for (let i = 0; i < reference.length; i++) {
		const r = reference[i],
			c = candidate[i],
			o = oracle[i],
			mask = covered.get(r.name)
		for (let j = 0; j < r.body.length; j++) {
			const a = r.body[j],
				b = c.body[j],
				e = o.body[j],
				mapped = mask?.has(j) ?? false
			if (a !== e) counts.editorChanged++
			if (a !== b) counts.predictedChanged++
			if (a !== e && b === e) counts.matchedChanges++
			if (b !== e) {
				if (mapped) counts.coveredMismatch++
				else counts.uncoveredMismatch++
				details.push({ name: r.name, offset: j, reference: a, candidate: b, editor: e, mapped })
			} else if (!mapped && a === e) counts.unchangedUncovered++
		}
	}
	return { counts, details }
}

/** DEV131 candidate mirror: two captured baselines and three independent changes. */
export function reconstructAutoMicMutes(
	reference: readonly SceneRecord[],
	candidate: readonly SceneRecord[],
	mutes: ReadonlyMap<number, boolean>,
): SceneRecord[] {
	const a = reference.find((r) => r.name === 'Input Mixer'),
		b = reference.find((r) => r.name === 'AutoMicMixer')
	if (!a || !b || a.body.length !== 3320 || b.body.length !== 358 || mutes.size !== 48)
		throw new Error('AutoMicMixer mute mirror layout not verified')
	const next = candidate.map((r) => ({ ...r, body: Buffer.from(r.body) }))
	const target = next.find((r) => r.name === 'AutoMicMixer')
	if (!target || target.body.length !== 358) throw new Error('AutoMicMixer candidate layout mismatch')
	for (let i = 0; i < 48; i++) {
		const m = mutes.get(i + 1),
			v = a.body[55 + i * 69]
		if (typeof m !== 'boolean' || (v !== 0 && v !== 1) || b.body[214 + i] !== v)
			throw new Error(`AutoMicMixer mute mirror baseline mismatch CH${i + 1}`)
		target.body[214 + i] = m ? 1 : 0
	}
	return next
}

/** Report actual per-family coverage, without treating unchanged bytes as static. */
export function summarizeSceneCoverage(
	records: readonly SceneRecord[],
	covered: ReadonlyMap<string, ReadonlySet<number>>,
): { family: string; records: number; bodyBytes: number; mapped: number; unmapped: number }[] {
	const groups = new Map<
		string,
		{ family: string; records: number; bodyBytes: number; mapped: number; unmapped: number }
	>()
	for (const r of records) {
		const family = r.name.split(',')[0]
		let row = groups.get(family)
		if (!row) {
			row = { family, records: 0, bodyBytes: 0, mapped: 0, unmapped: 0 }
			groups.set(family, row)
		}
		const count = [...(covered.get(r.name) ?? [])].filter(
			(i) => Number.isInteger(i) && i >= 0 && i < r.body.length,
		).length
		row.records++
		row.bodyBytes += r.body.length
		row.mapped += count
		row.unmapped += r.body.length - count
	}
	return [...groups.values()].sort((a, b) => b.unmapped - a.unmapped || a.family.localeCompare(b.family))
}
