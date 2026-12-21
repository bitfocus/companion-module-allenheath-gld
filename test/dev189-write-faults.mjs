import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPeer, delay } from './dev189-peer.mjs'
import {
	MixerSession,
	attachPersistent,
	detachPersistent,
	protectedState,
	recoverableIdleFault,
} from '../dist/protected-read.js'
import { protectedCopy, pendingSceneWrite } from '../dist/protected-scene-write.js'
import { loadSceneBackup, sceneFingerprint } from '../dist/scene-backup.js'
// Each failure case gets its own process and temporary HOME so the durable
// protection latch remains isolated, even when both use the same loopback IP.
const mode = process.argv[2]
if (mode === undefined) {
	for (const scenario of ['drop', 'fin', 'mismatch']) {
		const result = spawnSync(process.execPath, [process.argv[1], scenario], { stdio: 'inherit', timeout: 45000 })
		if (result.error || result.status !== 0) throw new Error(`Failed ${scenario}: ${result.error ?? result.status}`)
	}
	// eslint-disable-next-line n/no-process-exit -- Parent dispatcher must not execute child-only fault scenario.
	process.exit(0)
}
assert(['drop', 'fin', 'mismatch'].includes(mode))
const host = '127.0.0.1'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev189-faults-'))
process.env.HOME = home
const image = (n) => ({
	scene: [Buffer.alloc(320, n), ...Array.from({ length: 4 }, () => Buffer.alloc(15000, n)), Buffer.alloc(4835, n)],
	filter: Buffer.alloc(1240, n),
})
try {
	const original = image(55)
	const peer = await createPeer({
		host,
		port: 51321,
		scenes: new Map([
			[58, image(12)],
			[190, original],
		]),
	})
	let faults = 0
	const session = new MixerSession(host)
	const owner = attachPersistent(
		session,
		() => {},
		() => faults++,
		() => {},
		() => true,
	)
	try {
		if (mode === 'drop') peer.breakUpload()
		else if (mode === 'fin') peer.finUpload()
		else peer.mismatch()
		const copy = () =>
			protectedCopy(
				session,
				58,
				190,
				() => {},
				() => {},
				() => true,
			)
		await assert.rejects(copy(), /WRITE MAY HAVE OCCURRED/)
		const journal = pendingSceneWrite(session)
		assert(journal)
		assert.equal(journal.destination, 190)
		assert.equal(sceneFingerprint(loadSceneBackup(session, journal.backupId).image), sceneFingerprint(original))
		assert(protectedState(session).fault)
		assert(!recoverableIdleFault(protectedState(session)))
		await assert.rejects(copy(), /Unresolved previous/)
		assert.deepEqual(peer.stats.uploads, [190])
		assert.equal(peer.stats.connections, 1)
		await delay(25)
		assert(!owner.healthy)
		console.log(
			'PASS ' +
				mode +
				': pending write retained in session, original backup intact, single upload, no reconnect or retry',
		)
	} finally {
		await detachPersistent(session, owner)
		await peer.close()
	}
} finally {
	fs.rmSync(home, { recursive: true, force: true })
}
