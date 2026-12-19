import { protectedReader, PRODUCTION_LIMITS, STORE_LIMITS, type Limits } from './protected-read.js'
import {
	auditFullSnapshot,
	storeSnapshotObjects,
	confirmStoreInputLevels,
	validateFullSnapshotLayout,
} from './full-snapshot.js'
import { parseSceneRecords, serializeSceneRecords } from './scene-records.js'
import { prepareStandaloneStore } from './scene-operations.js'
import { sceneFingerprint, type SceneImage } from './scene-backup.js'
import {
	readProtectedScene,
	protectedTransfer,
	requireNoPending,
	copyImage,
	type BackupObserver,
} from './protected-scene-write.js'
export type StoreCallbacks = {
	active: (d: number) => void
	progress: (done: number, total: number) => void
	captured: () => void
	stage: (p: 'storing' | 'verifying') => void
	verified: (d: number, wrote: boolean) => void
}
const check = (valid: () => boolean) => {
	if (!valid()) throw new Error('Store invalidated; mixer changed or connection lost')
}
/** Prior DEV180 partial Store mapping, now using only the guarded transport.
 * Preflight every target and capture mapped live state once, before any write. */
export async function protectedStore(
	host: string,
	targets: readonly number[],
	blankTemplate: number,
	valid: () => boolean,
	log: (m: string) => void,
	cb: StoreCallbacks,
	beforeWrite?: BackupObserver,
	explicitTemplate?: number,
	limits: Limits = PRODUCTION_LIMITS,
	bulkLimits: Limits = STORE_LIMITS,
): Promise<void> {
	const number = (n: number) => Number.isInteger(n) && n >= 1 && n <= 500
	if (
		!targets.length ||
		new Set(targets).size !== targets.length ||
		targets.some((d) => !number(d)) ||
		(explicitTemplate !== undefined && !number(explicitTemplate))
	)
		throw new Error('NO WRITE SENT: invalid Store selection')
	check(valid)
	requireNoPending(host)
	const images = new Map<number, SceneImage | null>()
	const read = async (d: number) => {
		check(valid)
		if (!images.has(d)) images.set(d, await readProtectedScene(host, d, log, valid, limits))
		check(valid)
		return images.get(d)!
	}
	const plan: { scene: number; original: SceneImage | null; template: SceneImage }[] = []
	for (const d of targets) {
		cb.active(d)
		const original = await read(d)
		let template = explicitTemplate !== undefined ? await read(explicitTemplate) : original
		if (!template && !original && explicitTemplate === undefined) {
			if (!number(blankTemplate) || targets.includes(blankTemplate))
				throw new Error(
					`NO WRITE SENT: Scene ${d} is blank; configure a populated Blank Store template outside the targets`,
				)
			template = await read(blankTemplate)
		}
		if (!template) throw new Error('NO WRITE SENT: template is blank')
		// Validate all layouts before expensive capture; do not infer unknown mappings.
		validateFullSnapshotLayout(parseSceneRecords(Buffer.concat(template.scene.slice(1))))
		if (original) validateFullSnapshotLayout(parseSceneRecords(Buffer.concat(original.scene.slice(1))))
		plan.push({ scene: d, original, template })
	}
	cb.active(targets[0])
	check(valid)
	const objects = storeSnapshotObjects()
	const total = objects.reduce((n, o) => n + o.fields.length, 0)
	log(
		`DEV188 STORE CAPTURE ${objects.length} objects, ${total} mapped parameters; keep mixer unchanged; persistent subscription image (or bounded offline test transport)`,
	)
	const reader = protectedReader(host, log, bulkLimits, true)
	let values: Map<string, Map<number, Buffer>>
	try {
		values = (await reader.readMany(objects, valid, cb.progress)).values
	} finally {
		reader.close()
	}
	check(valid)
	await confirmStoreInputLevels(
		values,
		async (fields) => {
			const fresh = protectedReader(host, log, bulkLimits, true, true)
			try {
				return (await fresh.readMany([{ name: 'Input Mixer', fields }], valid, () => {})).values.get('Input Mixer')!
			} finally {
				fresh.close()
			}
		},
		valid,
		log,
	)
	const candidates = plan.map(({ scene, original, template }) => {
		check(valid)
		const reference = Buffer.concat(template.scene.slice(1)),
			records = parseSceneRecords(reference)
		const a = auditFullSnapshot(records, values, false),
			c = a.counts
		if (c.inputUnknown || c.stripUnknown || c.processingUnknown || c.observationUnknown)
			throw new Error(`NO WRITE SENT: Scene ${scene} mapped capture incomplete ${JSON.stringify(c)}`)
		const candidate = serializeSceneRecords(a.processing.records)
		const destination = original ?? copyImage(template, scene)
		const upload = prepareStandaloneStore(reference, candidate, destination.scene)
		const image = { scene: upload, filter: destination.filter }
		log(
			`DEV188 STORE CANDIDATE ${scene} mapped=${[...a.covered.values()].reduce((n, s) => n + s.size, 0)}/${a.bodyBytes}; unmapped data inherited`,
		)
		return { scene, image, expectedCurrent: original ? sceneFingerprint(original) : null }
	})
	check(valid)
	cb.captured()
	for (const { scene, image, expectedCurrent } of candidates) {
		cb.active(scene)
		check(valid)
		const wrote = await protectedTransfer(
			host,
			scene,
			image,
			log,
			valid,
			(phase, p) => {
				if (phase === 'copying') cb.stage('storing')
				else if (phase === 'verifying' && p < 100) cb.stage('verifying')
			},
			beforeWrite,
			expectedCurrent,
			limits,
		)
		cb.verified(scene, wrote)
	}
}
