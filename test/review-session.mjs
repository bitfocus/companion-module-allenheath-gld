import assert from 'node:assert/strict'
import ModuleInstance from '../dist/main.js'
import {
	attachPersistent,
	detachPersistent,
	protectedState,
	suspendHost,
	protectionDelay,
} from '../dist/protected-read.js'
import { loadSceneBackup, saveSceneBackup, sceneFingerprint } from '../dist/scene-backup.js'
import { protectedCopy, pendingSceneWrite } from '../dist/protected-scene-write.js'
import { createPeer } from './dev189-peer.mjs'
const host = '127.0.0.1'
const make = (id) => new ModuleInstance({ _isInstanceContext: true, id })
const first = make('first')
const second = make('second')
const a = first.session(host)
const b = second.session(host)
assert.notEqual(a, b)
assert.equal(a, first.session(host))
suspendHost(b, 'test fault')
assert(!protectedState(a).fault)
assert(!protectedState(second.session('192.0.2.2')).fault)
const image = (n) => ({
	scene: [Buffer.alloc(320, n), ...Array.from({ length: 4 }, () => Buffer.alloc(15000, n)), Buffer.alloc(100, n)],
	filter: Buffer.alloc(1240, n),
})
const original = image(7)
const peer = await createPeer({
	host,
	port: 51321,
	scenes: new Map([
		[1, image(4)],
		[2, original],
	]),
})
const logs = []
const log = (m) => logs.push(m)
const owner = attachPersistent(
	a,
	log,
	() => {},
	() => {},
)
try {
	assert.throws(
		() =>
			attachPersistent(
				a,
				log,
				() => {},
				() => {},
			),
		/already registered/,
	)
	await protectedCopy(
		a,
		1,
		2,
		log,
		() => {},
		() => true,
	)
	assert.deepEqual(peer.stats.uploads, [2])
	assert.equal(pendingSceneWrite(a), undefined)
	const id = a.backups.get(2).id
	assert.throws(() => loadSceneBackup(b, id), /unavailable/)
	const fingerprint = sceneFingerprint(original)
	original.filter.fill(0)
	loadSceneBackup(a, id).image.scene[1].fill(1)
	assert.equal(sceneFingerprint(loadSceneBackup(a, id).image), fingerprint)
	for (let i = 3; i <= 11; i++) saveSceneBackup(a, i, null)
	assert.throws(() => saveSceneBackup(a, 12, null), /limit/)
	assert.equal(a.backups.size, 10)
	assert(logs.some((m) => m.includes('WRITE VERIFIED')))
} finally {
	await detachPersistent(a, owner)
	await peer.close()
}
assert(protectionDelay(first.session(host)) > 34000)
assert.equal(a.busy, false)
const restarted = make('restarted').session(host)
assert.equal(restarted.backups.size, 0)
assert.equal(protectedState(restarted).fault, undefined)
assert.equal(protectionDelay(restarted), 0)
console.log(
	'PASS instance and host isolation, single owner, verified upload, bounded independent Undo copies, cooldown and fresh instance',
)
