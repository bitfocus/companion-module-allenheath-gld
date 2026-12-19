import { validateImage, sceneFingerprint, type SceneImage } from './scene-backup.js'
import { readProtectedScene, protectedTransfer, type BackupObserver } from './protected-scene-write.js'
import { type Limits, PRODUCTION_LIMITS } from './protected-read.js'

// Physical A/B capture (firmware 1.63) verifies the field location
// and the original five raw values. Whole seconds and fractional hundredths
// are an inferred representation, pending hardware validation of 0.5 s.
export type FadeChoice = { label: string; raw: number }
export const CUSTOM_FADE_DEFAULT = 10 // integer half-second ticks = 5.0 s
export const CUSTOM_FADE_MAX = 40 // 20 s
export function customFade(ticks: number): FadeChoice {
	if (!Number.isInteger(ticks) || ticks < 0 || ticks > CUSTOM_FADE_MAX) throw new Error('Invalid crossfade duration')
	return { label: `${(ticks / 2).toFixed(1)}s`, raw: (Math.floor(ticks / 2) << 8) | (ticks % 2 ? 50 : 0) }
}
export function adjustFade(ticks: number, delta: -1 | 1): number {
	return Math.max(0, Math.min(CUSTOM_FADE_MAX, ticks + delta))
}
export const FADE_PRESETS: readonly FadeChoice[] = [
	{ label: 'NONE', raw: 0x0000 },
	{ label: '1s', raw: 0x0100 },
	{ label: '~3s', raw: 0x030c },
	{ label: '~5s', raw: 0x0528 },
	{ label: '~10s', raw: 0x0a14 },
	{ label: '15s', raw: 0x0f00 },
	{ label: '20s', raw: 0x1400 },
]
export const FADE_CUSTOM_INDEX = FADE_PRESETS.length
export const FADE_CUSTOM_KEYS = { minus: 0, value: 1, plus: 2, apply: 3, back: 4 } as const
function allowedFade(raw: number): boolean {
	return (
		Number.isInteger(raw) &&
		(FADE_PRESETS.some((p) => p.raw === raw) ||
			Array.from({ length: CUSTOM_FADE_MAX + 1 }, (_, i) => customFade(i).raw).includes(raw))
	)
}
export function fadeImage(original: SceneImage, raw: number): SceneImage {
	validateImage(original)
	if (!allowedFade(raw)) throw new Error('Unsupported fade encoding')
	const metadata = Buffer.from(original.scene[0])
	metadata.writeUInt16BE(raw, 314)
	return { scene: [metadata, ...original.scene.slice(1)], filter: original.filter }
}
// Preflight every selected scene before the first write. Each protected transfer
// re-reads its destination and checks the complete preflight fingerprint.
export async function protectedFadeBatch(
	host: string,
	targets: readonly number[],
	raw: number,
	log: (m: string) => void,
	valid: () => boolean,
	beforeWrite?: BackupObserver,
	onVerified?: (d: number, wrote: boolean) => void,
	limits: Limits = PRODUCTION_LIMITS,
): Promise<void> {
	if (
		!allowedFade(raw) ||
		!targets.length ||
		new Set(targets).size !== targets.length ||
		targets.some((d) => !Number.isInteger(d) || d < 1 || d > 500)
	)
		throw new Error('NO WRITE SENT: invalid fade selection')
	const plans: { destination: number; original: SceneImage; next: SceneImage }[] = []
	for (const destination of targets) {
		if (!valid()) throw new Error('NO WRITE SENT: fade invalidated')
		const original = await readProtectedScene(host, destination, log, valid, limits)
		if (!original) throw new Error(`NO WRITE SENT: Scene ${destination} is blank`)
		plans.push({ destination, original, next: fadeImage(original, raw) })
	}
	for (const { destination, original, next } of plans) {
		if (!valid()) throw new Error('Fade invalidated')
		const wrote = await protectedTransfer(
			host,
			destination,
			next,
			log,
			valid,
			() => {},
			beforeWrite,
			sceneFingerprint(original),
			limits,
		)
		onVerified?.(destination, wrote)
	}
}
