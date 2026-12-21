import type { MixerSession } from './protected-read.js'
import {
	saveSceneBackup,
	sceneFingerprint,
	validateImage,
	type SceneImage,
	type BeforeSceneWrite,
} from './scene-backup.js'
import { protectedSceneReader, protectedSceneWriter, suspendHost } from './protected-read.js'
export type BackupObserver = (
	destination: number,
	original: SceneImage | null,
	backupId: string,
) => ReturnType<BeforeSceneWrite>
export type WriteProgress = (stage: 'reading' | 'copying' | 'verifying', percent: number) => void
export function pendingSceneWrite(
	host: MixerSession,
): { destination: number; backupId: string; expected: string } | undefined {
	return host.pending && { ...host.pending }
}
export function requireNoPending(host: MixerSession): void {
	if (pendingSceneWrite(host))
		throw new Error('Unresolved previous scene write; inspect console and Companion log before another write')
}
function markPending(host: MixerSession, destination: number, backupId: string, expected: string) {
	requireNoPending(host)
	host.pending = { destination, backupId, expected }
}
const sceneNumber = (n: number) => Number.isInteger(n) && n >= 1 && n <= 500
const check = (valid: () => boolean) => {
	if (!valid()) throw new Error('Scene operation invalidated')
}
export async function readProtectedScene(
	host: MixerSession,
	scene: number,
	valid: () => boolean,
): Promise<SceneImage | null> {
	const link = protectedSceneReader(host)
	try {
		return await link.read(scene, valid)
	} finally {
		link.close()
	}
}
/** Backup and intent precede every actual write. Null expectedCurrent means confirmed blank. */
export async function protectedTransfer(
	host: MixerSession,
	destination: number,
	image: SceneImage,
	log: (m: string) => void,
	valid: () => boolean,
	progress: WriteProgress = () => {},
	beforeWrite?: BackupObserver,
	expectedCurrent?: string | null,
): Promise<boolean> {
	let intent = false,
		noChange = false
	const completion: { finalize?: ReturnType<BeforeSceneWrite> } = {}
	let backupId = ''
	try {
		if (!sceneNumber(destination)) throw new Error('Invalid destination')
		validateImage(image)
		check(valid)
		requireNoPending(host)
		const expected = sceneFingerprint(image)
		const writer = protectedSceneWriter(host)
		try {
			await writer.write(destination, valid, (original) => {
				check(valid)
				requireNoPending(host)
				const observed = original ? sceneFingerprint(original) : null
				if (expectedCurrent !== undefined && observed !== expectedCurrent)
					throw new Error('Destination changed since preflight/last verified Copy or Store; refusing write')
				if (observed === expected) {
					noChange = true
					log(`DEV188 ALREADY MATCHES scene=${destination}; no write`)
					return undefined
				}
				backupId = saveSceneBackup(host, destination, original)
				completion.finalize = beforeWrite?.(destination, original, backupId)
				check(valid)
				markPending(host, destination, backupId, expected)
				intent = true
				log(`DEV188 WRITE INTENT scene=${destination} backup=${backupId} expected=${expected}`)
				progress('copying', 35)
				return image
			})
		} finally {
			writer.close()
		}
		check(valid)
		if (noChange) {
			progress('verifying', 100)
			return false
		}
		progress('verifying', 75)
		const actual = await readProtectedScene(host, destination, valid)
		check(valid)
		if (!actual || sceneFingerprint(actual) !== expected)
			throw new Error('Independent scene metadata, content or filter fingerprint mismatch')
		if (typeof completion.finalize === 'function') completion.finalize(actual)
		host.pending = undefined
		log(`DEV188 WRITE VERIFIED scene=${destination} fingerprint=${expected} backup=${backupId}; no recall`)
		progress('verifying', 100)
		return true
	} catch (e) {
		let uncertain = intent
		try {
			uncertain ||= !!pendingSceneWrite(host)
		} catch {
			uncertain = true
		}
		if (uncertain && intent) {
			try {
				suspendHost(host, 'DEV188 scene ' + destination + ' write not independently verified')
			} catch (err) {
				log('DEV188 persistent latch error ' + String(err))
			}
		}
		throw new Error(
			`${uncertain ? 'WRITE MAY HAVE OCCURRED — inspect the destination on the mixer' : 'NO WRITE SENT'}: ${String(e)}`,
			{ cause: e },
		)
	}
}
export function copyImage(image: SceneImage, destination: number): SceneImage {
	const metadata = Buffer.from(image.scene[0])
	metadata.fill(0, 0, 14)
	Buffer.from(`Scene ${destination}`, 'ascii').copy(metadata, 0)
	return { scene: [metadata, ...image.scene.slice(1)], filter: image.filter }
}
export async function protectedCopyBatch(
	host: MixerSession,
	source: number,
	targets: readonly number[],
	log: (m: string) => void,
	progress: (destination: number, stage: 'reading' | 'copying' | 'verifying', percent: number) => void,
	valid: () => boolean,
	beforeWrite?: BackupObserver,
	onVerified?: (d: number, wrote: boolean) => void,
): Promise<boolean> {
	let image: SceneImage | null
	try {
		if (
			!sceneNumber(source) ||
			!targets.length ||
			new Set(targets).size !== targets.length ||
			targets.some((d) => !sceneNumber(d) || d === source)
		)
			throw new Error('Invalid copy selection')
		check(valid)
		requireNoPending(host)
		progress(targets[0], 'reading', 0)
		image = await readProtectedScene(host, source, valid)
		if (!image) throw new Error('Source is blank')
		check(valid)
	} catch (e) {
		throw new Error('NO WRITE SENT: ' + String(e), { cause: e })
	}
	// Read source once for every destination; never automatically recall or retry.
	for (const destination of targets) {
		check(valid)
		progress(destination, 'reading', 25)
		const wrote = await protectedTransfer(
			host,
			destination,
			copyImage(image, destination),
			log,
			valid,
			(stage, p) => progress(destination, stage, p),
			beforeWrite,
			undefined,
		)
		onVerified?.(destination, wrote)
	}
	return true
}
export async function protectedCopy(
	host: MixerSession,
	source: number,
	destination: number,
	log: (m: string) => void,
	progress: WriteProgress,
	valid: () => boolean,
	beforeWrite?: BackupObserver,
): Promise<boolean> {
	return protectedCopyBatch(
		host,
		source,
		[destination],
		log,
		(_d, stage, p) => progress(stage, p),
		valid,
		beforeWrite,
		undefined,
	)
}
export async function protectedUndo(
	host: MixerSession,
	destination: number,
	image: SceneImage,
	expectedCurrent: string,
	log: (m: string) => void,
	valid: () => boolean,
	progress: WriteProgress = () => {},
): Promise<boolean> {
	if (!/^[a-f0-9]{64}$/.test(expectedCurrent)) throw new Error('NO WRITE SENT: invalid Undo fingerprint')
	return protectedTransfer(host, destination, image, log, valid, progress, undefined, expectedCurrent)
}
