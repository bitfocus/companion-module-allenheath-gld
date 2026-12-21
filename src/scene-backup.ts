import { createHash, randomBytes } from 'node:crypto'
import type { MixerSession } from './protected-read.js'
import { SERVICE_SLOTS } from './service-layout.js'
export type SceneImage = { scene: Buffer[]; filter: Buffer }
// The optional callback receives the exact independently verified post-write image.
export type BeforeSceneWrite = (
	destination: number,
	original: SceneImage | null,
) => void | ((actual: SceneImage) => void)
export function sceneFingerprint(image: SceneImage): string {
	validateImage(image)
	const h = createHash('sha256')
	for (const b of [...image.scene, image.filter]) {
		const n = Buffer.alloc(4)
		n.writeUInt32BE(b.length)
		h.update(n)
		h.update(b)
	}
	return h.digest('hex')
}
export function validateImage(image: SceneImage): void {
	const s = image.scene,
		f = image.filter
	if (
		s.length !== 6 ||
		s[0].length !== 320 ||
		s[0].every((b) => b === 0) ||
		s.slice(1, 5).some((b) => b.length !== 15000) ||
		s[5].length < 1 ||
		s[5].length >= 15000 ||
		f.length !== 1240
	)
		throw new Error('Unsupported or incomplete scene image')
}

function clone(image: SceneImage | null): SceneImage | null {
	return image && { scene: image.scene.map((b) => Buffer.from(b)), filter: Buffer.from(image.filter) }
}
export function saveSceneBackup(host: MixerSession, destination: number, original: SceneImage | null): string {
	if (host.pending || !Number.isInteger(destination) || destination < 1 || destination > 500)
		throw new Error('Cannot capture scene backup')
	if (!host.backups.has(destination) && host.backups.size >= SERVICE_SLOTS.length)
		throw new Error('Undo batch exceeds scene slot limit')
	const id = randomBytes(16).toString('hex')
	host.backups.set(destination, { id, image: clone(original), fingerprint: original && sceneFingerprint(original) })
	return id
}
export function loadSceneBackup(host: MixerSession, id: string): { destination: number; image: SceneImage | null } {
	for (const [destination, entry] of host.backups) {
		if (entry.id !== id) continue
		if ((entry.image && sceneFingerprint(entry.image)) !== entry.fingerprint) throw new Error('Undo image changed')
		return { destination, image: clone(entry.image) }
	}
	throw new Error('Undo image unavailable in this session')
}
