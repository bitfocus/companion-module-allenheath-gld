import { parseSceneRecords, serializeSceneRecords, inputSceneLayout } from './scene-records.js'
export function prepareStandaloneStore(reference: Buffer, candidate: Buffer, target: Buffer[]): Buffer[] {
	if (candidate.length !== reference.length || reference.length <= 60000 || reference.length >= 75000)
		throw new Error('Unsupported template or candidate size')
	const r = parseSceneRecords(reference),
		c = parseSceneRecords(candidate)
	const layout = inputSceneLayout(r)
	if (
		inputSceneLayout(c) !== layout ||
		c.length !== r.length ||
		!serializeSceneRecords(r).equals(reference) ||
		!serializeSceneRecords(c).equals(candidate)
	)
		throw new Error('Unsupported scene layout')
	if (
		layout === 'short' &&
		!r.find((x) => x.name === 'AutoMicMixer')!.body.equals(c.find((x) => x.name === 'AutoMicMixer')!.body)
	)
		throw new Error('Short AutoMicMixer must remain opaque and unchanged')
	if (
		target.length !== 6 ||
		target[0].length !== 320 ||
		target.slice(1, 5).some((b) => b.length !== 15000) ||
		target[5].length !== reference.length - 60000
	)
		throw new Error('Destination must already exist with matching layout')
	const t = parseSceneRecords(Buffer.concat(target.slice(1)))
	if (
		t.length !== r.length ||
		r.some((v, i) =>
			[c[i], t[i]].some((w) => !w || w.name !== v.name || w.offset !== v.offset || w.body.length !== v.body.length),
		)
	)
		throw new Error('Scene layout mismatch')
	return [
		Buffer.from(target[0]),
		...Array.from({ length: 5 }, (_, i) => Buffer.from(candidate.subarray(i * 15000, (i + 1) * 15000))),
	]
}
