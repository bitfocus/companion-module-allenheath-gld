import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import ModuleInstance from '../dist/main.js'
import { channelNamePlan } from '../dist/channel-names.js'
import { syncPlan } from '../dist/fast-sync.js'
import { protectedState, recoverableIdleFault, suspendHost, protectionDelay } from '../dist/protected-read.js'
import { createPeer, delay } from './dev189-peer.mjs'

const host = '127.0.0.1',
	home = fs.mkdtempSync(path.join(os.tmpdir(), 'gld197-'))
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
for (const o of channelNamePlan())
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
let gl = await createPeer({ host, port: 51321, values }),
	socket,
	midi,
	port,
	vars = {},
	logs = [],
	midiTx = 0,
	writeHistory = []
const openMidi = async (p = 0) => {
	const server = net.createServer((s) => {
		socket = s
		s.on('error', () => {})
		s.on('data', (b) => (midiTx += b.length))
	})
	await new Promise((r, j) => {
		server.once('error', j)
		server.listen(p, host, r)
	})
	return server
}
midi = await openMidi()
port = midi.address().port
const x = new ModuleInstance({ _isInstanceContext: true, id: 'dev197-cycle' })
Object.assign(x, {
	log: (_l, m) => logs.push(m),
	setVariableValues: (v) => {
		Object.assign(vars, v)
		if (v.gld_channel_catalog) writeHistory.push(v.gld_channel_catalog)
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
	assert(f(), logs.slice(-45).join('\n'))
}
const config = { host, port, enableServicePartialStore: false, mainMixIndex: 11, subMixIndex: 6, service_song1: '59' }
try {
	await x.init(config)
	await until(() => x.isMixerOnline())
	// Only the test's startup grace and the MIDI-only retry timer are accelerated;
	// the automatic recovery cooldown, socket negotiation, reads and heartbeat are real.
	x.production.connectedAt = Date.now() - 16000
	x.readNotBefore = Date.now()
	x.wakeReadScheduler()
	await until(() => x.getSyncLabel() === 'SYNCED')
	const firstCatalog = vars.gld_channel_catalog
	assert.equal(x.autoRecoveryStableMs, 60000)
	assert.equal(gl.stats.connections, 1)
	gl.idleFin()
	await until(() => x.ahnetLocked && recoverableIdleFault(protectedState(x.session(host))))
	assert.equal(x.getSyncLabel(), 'RECOVERY WAIT')
	assert.equal(vars.gld_channel_catalog, firstCatalog)
	// With MIDI remaining online, production 60s gate must still block the automatic attempt.
	await x.maybeAutoRecover()
	assert(protectedState(x.session(host)).fault)
	assert.equal(gl.stats.connections, 1)
	socket.end()
	await until(() => !x.isMixerOnline() && !!x.reconnectTimer)
	assert(recoverableIdleFault(protectedState(x.session(host))))
	console.log(
		'PASS AH-Net FIN then MIDI FIN: session idle recovery classification, no write, retained catalog, MIDI-only reconnect scheduled',
	)
	await gl.close()
	gl = undefined
	await new Promise((r) => midi.close(r))
	midi = undefined
	// Accelerate the already verified/scheduled 35s MIDI-only retry while board is off.
	await x.connect()
	await until(() => !!x.reconnectTimer)
	assert(!x.isMixerOnline())
	assert(recoverableIdleFault(protectedState(x.session(host))))
	// Reopen the simulated mixer. MIDI's normal 5s initial retry must find it.
	gl = await createPeer({ host, port: 51321, values })
	midi = await openMidi(port)
	await until(() => x.isMixerOnline(), 10000)
	assert.equal(gl.stats.connections, 0)
	assert.equal(x.getSyncLabel(), 'RECOVERY WAIT')
	await x.maybeAutoRecover()
	assert(protectedState(x.session(host)).fault)
	assert.equal(gl.stats.connections, 0)
	// Speed the stable-MIDI age gate only after proving actual 60s configured and no early read.
	x.autoRecoveryStableMs = 200
	x.production.connectedAt = Date.now() - 16000
	x.nextAutoRecoveryCheck = 0
	await x.maybeAutoRecover()
	await until(() => !protectedState(x.session(host)).fault)
	const lastAuto = protectedState(x.session(host)).lastAutoRecovery
	assert(lastAuto > 0)
	assert(protectionDelay(x.session(host)) > 34000)
	assert.equal(gl.stats.connections, 0)
	assert.equal(vars.gld_channel_catalog, firstCatalog)
	console.log(
		'PASS board-off MIDI refusals, automatic board-on recovery, session retry budget and real 35s cooldown before AH-Net',
	)
	await until(() => x.getSyncLabel() === 'SYNCED', 44000)
	assert.equal(gl.stats.connections, 1)
	assert.equal(gl.stats.subscriptions, 196)
	assert.equal(gl.stats.uploads.length, 0)
	assert.equal(midiTx, 0)
	assert.equal(JSON.parse(vars.gld_channel_catalog).channels.length, 48)
	assert(writeHistory.filter((v) => JSON.parse(v).schema === 1).length > 0)
	assert.equal(protectedState(x.session(host)).lastAutoRecovery, lastAuto)
	console.log(
		'PASS automatic fresh verified readback of all 196 fields, same configuration, 48-input catalog, no MIDI commands or scene uploads',
	)
	// Repeat fault within 5m remains a hard stop, including after reloading the session state.
	gl.idleFin()
	await until(() => x.ahnetLocked && !!protectedState(x.session(host)).fault)
	assert(!recoverableIdleFault(protectedState(x.session(host))))
	assert.equal(x.getSyncLabel(), 'AH-NET PAUSED')
	assert.equal(protectedState(x.session(host)).lastAutoRecovery, lastAuto)
	x.nextAutoRecoveryCheck = 0
	await x.maybeAutoRecover()
	assert(protectedState(x.session(host)).fault)
	assert.equal(gl.stats.connections, 1)
	console.log('PASS second idle FIN within repeat window requires manual recovery and preserves session limit')
	// Legacy latch (no idle classification) and hard protocol/scene faults do not qualify.
	for (const [h, r] of [
		['127.0.0.8', 'DEV189 unexpected TCP FIN'],
		['127.0.0.9', 'DEV189 unexpected AH-Net frame'],
		['127.0.0.10', 'DEV188 scene 61 write not independently verified'],
	]) {
		suspendHost(x.session(h), r)
		assert(!recoverableIdleFault(protectedState(x.session(h))))
	}
	console.log('PASS legacy unclassified FIN, malformed frames and unverified writes remain manual')
} finally {
	await x.destroy()
	socket?.destroy()
	if (midi) await new Promise((r) => midi.close(r))
	if (gl) await gl.close()
	fs.rmSync(home, { recursive: true, force: true })
}
