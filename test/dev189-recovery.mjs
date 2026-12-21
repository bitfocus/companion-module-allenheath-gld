import assert from 'node:assert/strict'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import ModuleInstance from '../dist/main.js'
import { protectedState, suspendHost, protectionDelay } from '../dist/protected-read.js'
import { normalizeConfig } from '../dist/config.js'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev188-recovery-'))
process.env.HOME = home
const host = '127.0.0.1'
let peer,
	logs = [],
	midiTx = 0
const midi = net.createServer((s) => {
	peer = s
	s.on('error', () => {})
	s.on('data', (b) => (midiTx += b.length))
})
await new Promise((r) => midi.listen(0, host, r))
const x = new ModuleInstance({ _isInstanceContext: true, id: 'dev188-recovery' })
Object.assign(x, {
	log: (_l, m) => logs.push(m),
	setVariableValues: () => {},
	setActionDefinitions: () => {},
	setFeedbackDefinitions: () => {},
	setPresetDefinitions: () => {},
	setVariableDefinitions: () => {},
	checkFeedbacks: () => {},
	updateStatus: () => {},
})
try {
	assert.equal(normalizeConfig({ host }).protectedReadback, true)
	assert.equal(normalizeConfig({ host, protectedReadback: false }).protectedReadback, false)
	await x.init({
		host,
		port: midi.address().port,
		autoConnectReadback: false,
		autoSceneReadback: false,
		autoChannelNames: false,
	})
	await sleep(50)
	assert(x.isMixerOnline())
	peer.end()
	await sleep(70)
	assert(x.reconnectTimer)
	assert(!protectedState(x.session(host)).fault)
	console.log('PASS idle MIDI disconnect schedules one cautious reconnect without AH-Net latch')
	await x.connect()
	await sleep(80)
	assert(x.isMixerOnline())
	peer.end()
	await sleep(70)
	assert(!x.reconnectTimer)
	assert.match(protectedState(x.session(host)).fault, /repeated/)
	console.log('PASS repeated disconnect latches and stops automatic reconnect')
	await x.connect()
	await sleep(80)
	assert(x.ahnetLocked)
	await x.recoverProtection('RECOVER')
	assert(protectedState(x.session(host)).fault)
	x.productionStats().connectedAt = Date.now() - 61000
	await x.recoverProtection('wrong')
	assert(protectedState(x.session(host)).fault)
	await x.recoverProtection('RECOVER')
	assert(!protectedState(x.session(host)).fault)
	assert(!x.ahnetLocked)
	assert(protectionDelay(x.session(host)) > 34000)
	assert.equal(midiTx, 0)
	console.log('PASS explicit recovery requires healthy 60s, preserves full cooldown, no write')
	suspendHost(x.session(host), 'DEV188 scene 190 write not independently verified')
	await x.recoverProtection('RECOVER')
	assert(protectedState(x.session(host)).fault)
	console.log('PASS write fault cannot be cleared by generic recovery')
} finally {
	await x.destroy()
	peer?.destroy()
	await new Promise((r) => midi.close(r))
	fs.rmSync(home, { recursive: true, force: true })
}
