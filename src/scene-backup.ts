import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, readFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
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
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export function backupDirectory(host: string): string {
	return join(homedir(), '.gld80-scene-backups', hash(host).slice(0, 16))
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
export function saveSceneBackup(
	host: string,
	destination: number,
	original: SceneImage | null,
	directory = backupDirectory(host),
): string {
	if (!Number.isInteger(destination) || destination < 1 || destination > 500)
		throw new Error('Invalid backup destination')
	if (original) validateImage(original)
	const id = `${Date.now()}-s${destination}-${randomBytes(8).toString('hex')}`
	const payload = JSON.stringify({
		version: 1,
		host,
		destination,
		createdAt: new Date().toISOString(),
		scene: original?.scene.map((b) => b.toString('base64')) ?? null,
		filter: original?.filter.toString('base64') ?? null,
	})
	mkdirSync(directory, { recursive: true, mode: 0o700 })
	const file = join(directory, id + '.json')
	let fd: number | undefined,
		created = false
	try {
		fd = openSync(file, 'wx', 0o600)
		created = true
		const contents = JSON.stringify({ payload, sha256: hash(payload) })
		writeFileSync(fd, contents)
		// Node 26 explicitly disallows fsync with the permission model, even with write permission.
		// Keep fsync in unrestricted runtimes; under Companion close and verify exact file contents.
		if (!process.permission) fsyncSync(fd)
		closeSync(fd)
		fd = undefined
		if (!process.permission && process.platform !== 'win32') {
			const dir = openSync(directory, 'r')
			try {
				fsyncSync(dir)
			} finally {
				closeSync(dir)
			}
		}
		if (readFileSync(file, 'utf8') !== contents) throw new Error('Backup readback mismatch')
		const checked = loadSceneBackup(host, id, directory)
		if (
			checked.destination !== destination ||
			(original
				? !checked.image || sceneFingerprint(checked.image) !== sceneFingerprint(original)
				: checked.image !== null)
		)
			throw new Error('Backup image verification failed')
		return id
	} catch (e) {
		if (fd !== undefined) closeSync(fd)
		if (created)
			try {
				unlinkSync(file)
			} catch {
				/* Best-effort cleanup; preserve the original outcome. */
			}
		throw e
	}
}
export function loadSceneBackup(
	host: string,
	id: string,
	directory = backupDirectory(host),
): { destination: number; image: SceneImage | null } {
	if (!/^\d{13}-s[1-9]\d{0,2}-[a-f0-9]{16}$/.test(id)) throw new Error('Invalid backup ID')
	const wrapper = JSON.parse(readFileSync(join(directory, id + '.json'), 'utf8'))
	if (typeof wrapper.payload !== 'string' || hash(wrapper.payload) !== wrapper.sha256)
		throw new Error('Backup checksum mismatch')
	const p = JSON.parse(wrapper.payload)
	if (
		p.version !== 1 ||
		p.host !== host ||
		!Number.isInteger(p.destination) ||
		p.destination < 1 ||
		p.destination > 500 ||
		Number(id.split('-')[1].slice(1)) !== p.destination
	)
		throw new Error('Backup identity mismatch')
	if (p.scene === null && p.filter === null) return { destination: p.destination, image: null }
	if (!Array.isArray(p.scene) || p.scene.some((v: unknown) => typeof v !== 'string') || typeof p.filter !== 'string')
		throw new Error('Invalid backup payload')
	const image = { scene: p.scene.map((v: string) => Buffer.from(v, 'base64')), filter: Buffer.from(p.filter, 'base64') }
	validateImage(image)
	return { destination: p.destination, image }
}
