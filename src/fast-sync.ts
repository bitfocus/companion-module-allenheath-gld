import { protectedReader, MIXER_LIMITS, type Limits, type ObjectPlan } from './protected-read.js'
export type SyncKind = 'input' | 'dca' | 'main' | 'sub'
export type SyncField = {
	name: string
	parameter: number
	width: 1 | 2
	kind: SyncKind
	index: number
	type: 'level' | 'mute'
}
export function syncPlan(channels: number[], outputs: boolean, main: number, sub: number): SyncField[] {
	const fields: SyncField[] = []
	const full = channels.length === 48 && Array.from({ length: 48 }, (_, i) => i + 1).every((i) => channels.includes(i))
	const add = (name: string, kind: SyncKind, index: number, level: number, mute: number, includeLevel = true) => {
		if (includeLevel) fields.push({ name, kind, index, parameter: level, width: 2, type: 'level' })
		fields.push({ name, kind, index, parameter: mute, width: 1, type: 'mute' })
	}
	// Full refresh includes all supported fields. Targeted reads select only requested fields.
	for (let i = 1; i <= 48; i++)
		if (channels.includes(i)) {
			if (full) add('Input Mixer', 'input', i, 0x1600 + i - 1, 0x1690 + i - 1)
			else
				fields.push({
					name: 'Input Mixer',
					kind: 'input',
					index: i,
					parameter: 0x1600 + i - 1,
					width: 2,
					type: 'level',
				})
		}
	if (full) for (let i = 1; i <= 16; i++) add('DCA Levels and Mutes', 'dca', i, 0x1000 + i - 1, 0x1010 + i - 1)
	if (full && main === 11) add('Mix Mixer', 'main', 1, 0x128a, 0x12b2, outputs)
	if (full && sub === 6) add('Mix Mixer', 'sub', 1, 0x1285, 0x12ad, outputs)
	return fields
}
export const fieldKey = (f: Pick<SyncField, 'kind' | 'index' | 'type'>): string => `${f.kind}:${f.index}:${f.type}`
export const targetedField = (
	kind: SyncKind,
	index: number,
	type: SyncField['type'],
	outputs: boolean,
	main: number,
	sub: number,
): SyncField | undefined =>
	syncPlan(
		Array.from({ length: 48 }, (_, i) => i + 1),
		outputs,
		main,
		sub,
	).find((f) => f.kind === kind && f.index === index && f.type === type)
export const validSyncValue = (f: SyncField, v: Buffer | undefined): boolean =>
	!!v &&
	v.length === f.width &&
	(f.type === 'mute'
		? v[0] === 0 || v[0] === 1
		: v.readUInt16BE() <= 0x26aa || (v.readUInt16BE() >= 0x4a00 && v.readUInt16BE() <= 0x8a00))
export function createFastSync(
	host: string,
	log: (s: string) => void,
	_port?: number,
	limits?: Limits,
): {
	cancel(): void
	read(
		plan: SyncField[],
		valid: () => boolean,
		progress: (done: number, total: number) => void,
		onField?: (f: SyncField, value: number | undefined, requestedAt: number) => void,
		extra?: {
			objects: readonly ObjectPlan[]
			complete: (values: ReadonlyMap<string, ReadonlyMap<number, Buffer>>) => void
		},
	): Promise<Map<SyncField, number>>
} {
	const session = protectedReader(host, log, limits ?? MIXER_LIMITS)
	let cancelled = false
	return {
		cancel() {
			cancelled = true
			session.close()
		},
		async read(
			plan: SyncField[],
			valid: () => boolean,
			progress: (done: number, total: number) => void,
			onField?: (f: SyncField, value: number | undefined, requestedAt: number) => void,
			extra?: {
				objects: readonly ObjectPlan[]
				complete: (values: ReadonlyMap<string, ReadonlyMap<number, Buffer>>) => void
			},
		) {
			const results = new Map<SyncField, number>()
			const current = () => !cancelled && valid()
			const objects: ObjectPlan[] = [...new Set(plan.map((f) => f.name))].map((name) => ({
				name,
				fields: plan.filter((f) => f.name === name),
			}))
			if (extra) objects.push(...extra.objects)
			const fields = new Map(plan.map((f) => [`${f.name}:${f.parameter}`, f]))
			try {
				const read = await session.readMany(objects, current, progress, (name, parameter, v, at) => {
					if (!current()) return
					const f = fields.get(`${name}:${parameter}`)
					if (!f) return
					const value = validSyncValue(f, v) ? v.readUIntBE(0, f.width) : undefined
					if (value !== undefined) results.set(f, value)
					else
						log(
							`DEV184 UNCALIBRATED ${f.kind} ${f.index} ${f.type} raw=${v.toString('hex')}; not promoted, no network retry`,
						)
					onField?.(f, value, at)
				})
				if (!current()) throw new Error('Sync superseded')
				extra?.complete(read.values)
				return results
			} finally {
				session.close()
				log(`DEV184 SYNC DATA validated=${results.size}/${plan.length}`)
			}
		},
	}
}
