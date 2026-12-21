import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import ModuleInstance from '../dist/main.js'
import { channelNamePlan, CHANNEL_CATALOG_UNAVAILABLE } from '../dist/channel-names.js'
import { syncPlan } from '../dist/fast-sync.js'
import { protectedState } from '../dist/protected-read.js'
import { createPeer, delay } from './dev189-peer.mjs'
const host = '127.0.0.1'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gld196-'))
process.env.HOME = home
const values = new Map()
for (const f of syncPlan(
	Array.from({ length: 48 }, (_, i) => i + 1),
	true,
	11,
	6,
)) {
	if (!values.has(f.name)) values.set(f.name, new Map())
	values.get(f.name).set(f.parameter, f.width === 2 ? Buffer.from([0x80, 0]) : Buffer.from([0]))
}
for (const o of channelNamePlan()) {
	values.set(
		o.name,
		new Map(
			o.fields.map((f, i) => {
				const b = Buffer.alloc(9)
				b.write((o.name.startsWith('Input') ? 'CH' : 'DCA') + (i + 1))
				return [f.parameter, b]
			}),
		),
	)
}
const gl = await createPeer({ host, port: 51321, values })
let socket,
	vars = {},
	logs = [],
	writes = [],
	midiTx = []
const midi = net.createServer((s) => {
	socket = s
	s.on('data', (b) => midiTx.push(Buffer.from(b)))
	s.on('error', () => {})
})
await new Promise((r) => midi.listen(0, host, r))
const x = new ModuleInstance({ _isInstanceContext: true, id: 'dev196-recall' })
Object.assign(x, {
	log: (_l, m) => logs.push(m),
	setVariableValues: (v) => {
		Object.assign(vars, v)
		if (v.gld_channel_catalog !== undefined) writes.push(v.gld_channel_catalog)
	},
	setActionDefinitions: () => {},
	setFeedbackDefinitions: () => {},
	setPresetDefinitions: () => {},
	setVariableDefinitions: () => {},
	checkFeedbacks: () => {},
	updateStatus: () => {},
})
const until = async (f, ms = 12000) => {
	const end = Date.now() + ms
	while (!f() && Date.now() < end) await delay(20)
	assert(f(), logs.slice(-30).join('\n'))
}
try {
	await x.init({
		host,
		port: midi.address().port,
		enableServicePartialStore: false,
		mainMixIndex: 11,
		subMixIndex: 6,
		service_song1: '59',
		service_song2: '60',
		service_song3: '61',
	})
	await until(() => x.isMixerOnline())
	assert.equal(vars.gld_channel_catalog, CHANNEL_CATALOG_UNAVAILABLE)
	// Accelerate only the startup grace in this loopback regression. The actual read, heartbeat and recall timers are real.
	x.production.connectedAt = Date.now() - 16000
	x.readNotBefore = Date.now()
	x.wakeReadScheduler()
	await until(() => x.getSyncLabel() === 'SYNCED')
	assert.equal(JSON.parse(vars.gld_channel_catalog).channels.length, 48)
	const startIndex = writes.length,
		subCount = gl.stats.subscriptions
	assert.equal(subCount, 196)
	assert.equal(gl.stats.connections, 1)
	x.recallScene(59)
	x.recallScene(60)
	x.recallScene(61)
	assert.equal(x.getSyncLabel(), 'SYNC QUEUED')
	assert.equal(x.getLastSceneForButtons(), 61)
	// Simulate a busy gate consuming the read timer without its usual explicit wake.
	x.muteCommandTokens.set('test', Symbol())
	await delay(750)
	assert(x.pendingFull)
	assert(!x.sceneRefreshTimer)
	x.muteCommandTokens.clear()
	await until(() => x.getSyncLabel() === 'SYNCED')
	assert(writes.slice(startIndex).every((v) => JSON.parse(v).schema === 1))
	assert.equal(gl.stats.subscriptions, subCount)
	assert.equal(gl.stats.connections, 1)
	assert.equal(Buffer.concat(midiTx).length, 15)
	console.log(
		'PASS rapid three-scene recall, busy timer recovery, persistent name catalog, same AH-Net session, exactly three MIDI recall writes',
	)
	const beforeEcho = writes.length
	socket.write(Buffer.from([0xb0, 0, 0, 0xc0, 58]))
	await until(() => x.getLastSceneForButtons() === 59 && x.getSyncLabel() === 'SYNCED')
	assert(writes.slice(beforeEcho).every((v) => JSON.parse(v).schema === 1))
	const renamed = Buffer.alloc(9)
	renamed.write('Vocals')
	gl.emit('Input Channel Name Colour Manager', 0x1000, renamed)
	await until(() => JSON.parse(vars.gld_channel_catalog).channels[0].name === 'Vocals')
	assert.equal(gl.stats.subscriptions, subCount)
	assert.equal(gl.stats.connections, 1)
	console.log('PASS console-origin recall and live renamed input refreshed through existing subscriptions')
	const catalog = vars.gld_channel_catalog
	gl.heartbeatEnabled(false)
	await until(() => x.ahnetLocked, 9000)
	assert(protectedState(x.session(host)).fault)
	assert.equal(x.getSyncLabel(), 'AH-NET PAUSED')
	x.recallScene(60)
	await delay(200)
	assert.equal(x.getSyncLabel(), 'AH-NET PAUSED')
	assert.equal(vars.gld_channel_catalog, catalog)
	assert.equal(gl.stats.connections, 1)
	assert.equal(gl.stats.uploads.length, 0)
	assert.equal(Buffer.concat(midiTx).length, 20)
	console.log(
		'PASS true heartbeat fault stays paused after MIDI recall; original timestamp preserved, no AH-Net retry or write',
	)
} finally {
	await x.destroy()
	socket?.destroy()
	await new Promise((r) => midi.close(r))
	await gl.close()
	fs.rmSync(home, { recursive: true, force: true })
}
