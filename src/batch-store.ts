import type { BeforeSceneWrite } from './scene-backup.js'
import { auditFullSnapshot, validateFullSnapshotLayout } from './full-snapshot.js'
import {
	auditSavedSceneRecords,
	standaloneTemplateStore,
	BlankSceneError,
	createBlankStore,
} from './scene-operations.js'
import { serializeSceneRecords, type SceneRecord } from './scene-records.js'

export type StoreBatchCallbacks = {
	active: (scene: number) => void
	captured: () => void
	stage: (phase: 'storing' | 'verifying') => void
	verified: (scene: number, wrote: boolean) => void
}
/** Build against each destination's own template. All candidates are checked before the first upload. */
export async function storeCapturedBatch(
	host: string,
	targets: readonly number[],
	first: readonly SceneRecord[],
	values: ReadonlyMap<string, ReadonlyMap<number, Buffer>>,
	valid: () => boolean,
	log: (m: string) => void,
	cb: StoreBatchCallbacks,
	blankTemplate = 0,
	firstTemplate = targets[0],
	beforeWrite?: BeforeSceneWrite,
): Promise<void> {
	if (
		!targets.length ||
		new Set(targets).size !== targets.length ||
		targets.some((d) => !Number.isInteger(d) || d < 1 || d > 500)
	)
		throw new Error('NO WRITE SENT: invalid batch destinations')
	const candidates: { scene: number; reference: Buffer; candidate: Buffer; template: number }[] = []
	for (const [i, scene] of targets.entries()) {
		cb.active(scene)
		if (!valid()) throw new Error('NO WRITE SENT: batch invalidated')
		let template = i === 0 ? firstTemplate : scene
		const records =
			i === 0
				? first
				: await auditSavedSceneRecords(host, scene, log)
						.then((x) => x.records)
						.catch(async (e) => {
							if (
								!(e instanceof BlankSceneError) ||
								!Number.isInteger(blankTemplate) ||
								blankTemplate < 1 ||
								blankTemplate > 500 ||
								targets.includes(blankTemplate)
							)
								throw e
							template = blankTemplate
							return (await auditSavedSceneRecords(host, template, log)).records
						})
		validateFullSnapshotLayout(records)
		const a = auditFullSnapshot(records, values, false),
			c = a.counts
		if (c.inputUnknown || c.stripUnknown || c.processingUnknown || c.observationUnknown || !valid())
			throw new Error(`NO WRITE SENT: Scene ${scene} candidate incomplete or invalidated`)
		const reference = serializeSceneRecords(records),
			candidate = serializeSceneRecords(a.processing.records)
		candidates.push({ scene, reference, candidate, template })
		log(
			`DEV162 CANDIDATE Scene ${scene} mapped=${[...a.covered.values()].reduce((n, s) => n + s.size, 0)}/${a.bodyBytes}; destination-specific partial reconstruction`,
		)
	}
	if (!valid()) throw new Error('NO WRITE SENT: batch invalidated before upload')
	cb.captured()
	for (const { scene, reference, candidate, template } of candidates) {
		cb.active(scene)
		if (!valid()) throw new Error(`Scene ${scene}: connection invalidated before write`)
		const wrote =
			template !== scene
				? await createBlankStore(host, template, scene, reference, candidate, valid, log, cb.stage, beforeWrite)
				: await standaloneTemplateStore(
						host,
						scene,
						scene,
						`OVERWRITE ${scene} PARTIAL`,
						reference,
						candidate,
						valid,
						log,
						true,
						cb.stage,
						beforeWrite,
					)
		cb.verified(scene, wrote)
	}
}
