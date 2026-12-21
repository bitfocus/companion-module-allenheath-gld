import os from 'node:os'
import path from 'node:path'
import { protectedState, persistentHealthy } from '../dist/protected-read.js'
import { pendingSceneWrite } from '../dist/protected-scene-write.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import ModuleInstance from '../dist/main.js'
import { createPeer, delay } from './dev189-peer.mjs'
import {
	auditFullSnapshot,
	storeSnapshotObjects,
	fullSnapshotObjects,
	validateFullSnapshotLayout,
} from '../dist/full-snapshot.js'
import { parseSceneRecords, serializeSceneRecords, stripObjects } from '../dist/scene-records.js'
// Fully synthetic layout derived from the mapping definitions, no console data.
const records = fullSnapshotObjects().map((o) => ({ name: o.name, offset: 0, body: Buffer.alloc(o.bytes) }))
records.push({ name: 'AutoMicMixer', offset: 0, body: Buffer.alloc(358) })
while (records.length < 767) records.push({ name: `Synthetic ${records.length}`, offset: 0, body: Buffer.alloc(1) })
const remaining = 64981 - serializeSceneRecords(records).length
assert(remaining >= 0)
records.at(-1).body = Buffer.alloc(remaining + 1)
const objects = storeSnapshotObjects()
const values = new Map(objects.map((o) => [o.name, new Map(o.fields.map((f) => [f.parameter, Buffer.alloc(f.width)]))]))
const word = (n) => {
	const b = Buffer.alloc(2)
	b.writeUInt16BE(n)
	return b
}
// Set legal synthetic fader levels and ensure nonzero changed state.
for (let i = 0; i < 48; i++) values.get('Input Mixer').set(0x1600 + i, word(0x8000))
for (const o of stripObjects())
	for (const f of o.fields) if (f.width === 2) values.get(o.name).set(f.parameter, word(0x8000))
values.get('Input Mixer').set(0x1600, word(0x8424))
const baseAudit = auditFullSnapshot(records, values, false)
assert.equal(
	baseAudit.counts.inputUnknown +
		baseAudit.counts.stripUnknown +
		baseAudit.counts.processingUnknown +
		baseAudit.counts.observationUnknown,
	0,
	JSON.stringify(baseAudit.counts),
)
const unknownRecord = records.find(
	(r) => !baseAudit.covered.get(r.name)?.has(0) && r.body.length > 0 && r.name !== 'AutoMicMixer',
)
assert(unknownRecord)
const originals = new Map()
for (const [d, short] of [
	[59, false],
	[60, true],
	[61, false],
]) {
	const rr = parseSceneRecords(serializeSceneRecords(records))
	if (short) {
		const am = rr.find((r) => r.name === 'AutoMicMixer')
		am.body = am.body.subarray(0, 212)
	}
	rr.find((r) => r.name === unknownRecord.name).body[0] = d
	const parsed = parseSceneRecords(serializeSceneRecords(rr))
	validateFullSnapshotLayout(parsed)
	originals.set(d, parsed)
}
const chunks = (r, d) => {
	const body = serializeSceneRecords(r)
	return [Buffer.alloc(320, d), ...Array.from({ length: 5 }, (_, i) => body.subarray(i * 15000, (i + 1) * 15000))]
}
const scenes = new Map([...originals].map(([d, r]) => [d, { scene: chunks(r, d), filter: Buffer.alloc(1240, d) }]))
const gl = await createPeer({ port: 51321, values, scenes, fragment: true })
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev189-ui-'))
process.env.HOME = home
let peer,
	defs,
	vars = {},
	logs = [],
	midiTx = 0
const midi = net.createServer((s) => {
	peer = s
	s.on('error', () => {})
	s.on('data', (b) => (midiTx += b.length))
})
await new Promise((r) => midi.listen(0, '127.0.0.1', r))
const x = new ModuleInstance({ _isInstanceContext: true, id: 'dev189-ui' })
Object.assign(x, {
	log: (_l, m) => logs.push(m),
	setVariableValues: (v) => Object.assign(vars, v),
	setActionDefinitions: (d) => (defs = d),
	setFeedbackDefinitions: () => {},
	setPresetDefinitions: () => {},
	setVariableDefinitions: () => {},
	checkFeedbacks: () => {},
	updateStatus: () => {},
})
const waitUntil = async (f, max = 45000) => {
	const end = Date.now() + max
	while (!f() && Date.now() < end) await delay(20)
	assert(f(), logs.slice(-40).join('\n'))
}
const wait = async () => {
	await waitUntil(() => !x.sceneWriteBusy && x.getServiceMode() === 'recall')
}
const action = async (id, options = {}) => defs[id].callback({ options })
try {
	const startup = Date.now()
	await x.init({
		host: '127.0.0.1',
		port: midi.address().port,
		autoConnectReadback: true,
		autoSceneReadback: true,
		autoChannelNames: true,
		mainMixIndex: 11,
		subMixIndex: 6,
		service_walkIn: '61',
		service_song1: '59',
		service_song2: '60',
		service_song3: '62',
		blankStoreTemplate: 61,
	})
	await waitUntil(() => logs.some((l) => l.includes('SYNC COMPLETE')))
	assert.equal(Object.keys(defs).length, 28)
	assert.equal(x.config.protectedReadback, true)
	assert.equal(x.config.enableServicePartialStore, true)
	assert(persistentHealthy(x.session('127.0.0.1')))
	assert.equal(gl.stats.connections, 1)
	assert.equal(vars.gld_mutes_known, '66')
	assert.equal(midiTx, 0)
	console.log('PASS full real-timing startup ' + (Date.now() - startup) + 'ms; 66 mutes, 64 names, no mixer writes')
	await waitUntil(() => logs.some((l) => l.includes('mapped Store subscription setup complete')), 65000)
	assert.equal(gl.stats.subscriptions, 2752)
	assert.equal(gl.stats.duplicates, 0)
	assert.equal(gl.stats.connections, 1)
	console.log(
		'PASS one-time warmup all 2752 mapped fields; ' +
			(Date.now() - startup) +
			'ms from startup; ' +
			gl.stats.registrations +
			' named objects; one TCP',
	)
	let start = Date.now()
	await action('serviceCopyButton')
	await action('serviceContextPress', { slot: 'walkIn' })
	await action('serviceContextPress', { slot: 'song1' })
	await action('serviceContextPress', { slot: 'song2' })
	await action('serviceCopyButton')
	await wait()
	assert.deepEqual(gl.stats.uploads, [59, 60])
	assert.equal(x.getUndoState().status, 'ready')
	assert.equal(midiTx, 0)
	console.log(
		'PASS actual smart Copy two populated destinations verified in ' + (Date.now() - start) + 'ms; one connection',
	)
	start = Date.now()
	await x.undoSceneWrite()
	await x.undoSceneWrite()
	assert.equal(x.getUndoState().status, 'verified', logs.slice(-30).join('\n'))
	assert.deepEqual(gl.stats.uploads, [59, 60, 59, 60])
	assert.deepEqual(scenes.get(59).scene, chunks(originals.get(59), 59))
	assert.deepEqual(scenes.get(60).scene, chunks(originals.get(60), 60))
	assert.equal(midiTx, 0)
	console.log('PASS actual smart Undo exact original scenes restored ' + (Date.now() - start) + 'ms')
	await delay(5100)
	start = Date.now()
	await action('serviceStoreButton')
	await action('serviceContextPress', { slot: 'song1' })
	await action('serviceContextPress', { slot: 'song2' })
	await action('serviceContextPress', { slot: 'song3' })
	await action('serviceStoreButton')
	await wait()
	assert.deepEqual(gl.stats.uploads, [59, 60, 59, 60, 59, 60, 62])
	assert.equal(gl.stats.subscriptions, 2752)
	assert.deepEqual(x.getStoreBatchState().verified, [59, 60, 62])
	assert.equal(midiTx, 0)
	console.log(
		'PASS actual Store Mixer button three verified destinations incl blank, cached 2752 fields, ' +
			(Date.now() - start) +
			'ms',
	)
	await delay(50)
	const pre = x.getMuteState('input', 38)
	assert.equal(typeof pre, 'boolean')
	let write = x.toggleMute('input', 38)
	await delay(25)
	gl.emit('Input Mixer', 0x1690 + 37, Buffer.from([pre ? 0 : 1]))
	await write
	assert.equal(x.getMuteState('input', 38), !pre)
	start = Date.now()
	write = x.toggleMute('input', 38)
	await delay(25)
	gl.emit('Input Mixer', 0x1690 + 37, Buffer.from([pre ? 1 : 0]))
	await write
	assert.equal(x.getMuteState('input', 38), pre)
	assert(Date.now() - start < 300)
	console.log('PASS live AH-Net mute feedback authorizes next toggle without 35s cooldown')
	// No feedback: cache cannot confirm an unobserved command.
	await x.toggleMute('input', 38)
	await delay(100)
	assert.equal(x.getMuteState('input', 38), undefined)
	assert(x.muteWriteAt.has('input:38'))
	gl.emit('Input Mixer', 0x1690 + 37, Buffer.from([pre ? 0 : 1]))
	await waitUntil(() => x.getMuteState('input', 38) === !pre, 1000)
	console.log('PASS stale cached value cannot confirm new MIDI command; later observed update resolves')
	const before = gl.stats.subscriptions
	const count = logs.filter((l) => l.includes('SYNC COMPLETE')).length
	start = Date.now()
	x.recallScene(61)
	await delay(60)
	gl.emit('Input Mixer', 0x1690 + 37, Buffer.from([pre ? 1 : 0]))
	await waitUntil(() => logs.filter((l) => l.includes('SYNC COMPLETE')).length > count, 3000)
	assert.equal(gl.stats.subscriptions, before)
	assert.equal(x.getMuteState('input', 38), pre)
	assert.equal(gl.stats.connections, 1)
	assert.equal(gl.stats.duplicates, 0)
	console.log(
		'PASS scene recall and subscription-image refresh ' +
			(Date.now() - start) +
			'ms, zero new subscriptions; live state',
	)
	assert(!protectedState(x.session('127.0.0.1')).fault)
	assert(!pendingSceneWrite(x.session('127.0.0.1')))
	console.log('PASS 28 public actions, no recovery fault, one TCP connection, no duplicate subscriptions')
} finally {
	await x.destroy()
	peer?.destroy()
	await new Promise((r) => midi.close(r))
	await gl.close()
	fs.rmSync(home, { recursive: true, force: true })
}
