import assert from 'node:assert/strict'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import ModuleInstance from '../dist/main.js'
import { targetedField } from '../dist/fast-sync.js'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev185-state-'))
process.env.HOME = home
const host = '127.0.0.1'
let peer,
	packets = [],
	vars = {},
	logs = [],
	defs
const midi = net.createServer((s) => {
	peer = s
	s.on('data', (b) => packets.push(Buffer.from(b)))
	s.on('error', () => {})
})
await new Promise((r) => midi.listen(0, host, r))
const x = new ModuleInstance({ _isInstanceContext: true, id: 'dev185-state' })
Object.assign(x, {
	log: (l, m) => logs.push(m),
	setVariableValues: (v) => Object.assign(vars, v),
	setActionDefinitions: (d) => (defs = d),
	setFeedbackDefinitions: () => {},
	setPresetDefinitions: () => {},
	setVariableDefinitions: () => {},
	checkFeedbacks: () => {},
	updateStatus: () => {},
})
const field = (kind, index, type) => targetedField(kind, index, type, true, 11, 6),
	level = field('input', 41, 'level'),
	dca = field('dca', 1, 'level'),
	mute = field('input', 38, 'mute'),
	main = field('main', 1, 'level')
const realNow = Date.now
let clock = realNow()
const at = (ms = 0) => clock + ms
const advance = (ms) => {
	clock += ms
	x.maintainMixerState()
}
const bytes = () => Buffer.concat(packets).length
try {
	await x.init({
		host,
		port: midi.address().port,
		protectedReadback: true,
		enableExperimentalRead: true,
		confirmExperimentalRead: true,
		enableReadOnlyCacheInit: true,
		enableSnapshotRelative: true,
		enableMixMixerReadback: true,
		mainMixIndex: 11,
		subMixIndex: 6,
		autoConnectReadback: false,
		autoSceneReadback: false,
		autoChannelNames: false,
	})
	await sleep(100)
	assert(peer)
	assert.equal(Object.keys(defs).length, 28)
	// Freeze the clock only in state tests. A deliberately busy scheduler prevents network reads; real network path tested separately.
	Date.now = () => clock
	x.ahnetRunning = true
	x.applyVerifiedField(level, 0x8000, at())
	x.applyVerifiedField(dca, 0x8000, at())
	x.applyVerifiedField(main, 0x8000, at())
	x.applyVerifiedField(mute, 1, at())
	x.reportMuteCoverage('test')
	advance(95000)
	assert(x.initializedFaders.has(41))
	assert(x.confirmedDcaPositions.has('DCA 1'))
	assert(x.observedStripMidi.has('Mix 11'))
	assert.equal(x.getMuteState('input', 38), true)
	assert.equal(vars.gld_mutes_known, '1')
	assert.equal(x.pendingFields.size, 0)
	console.log('PASS observed state survives original 95s failure window without polling')
	// First and latest command timers are separate. 3s after first is not the latest echo deadline.
	assert(x.adjustFader(41, 1))
	const first = x.pendingWriteAt.get(41)
	advance(2500)
	assert(x.adjustFader(41, 1))
	const second = x.unverifiedTargets.get(41).sentAt
	advance(700)
	assert(x.commandedFaders.has(41))
	assert(!x.pendingFields.has('input:41:level'))
	assert.equal(x.pendingWriteAt.get(41), first)
	assert.equal(vars.gld_faders_known, '0')
	assert.match(vars.gld_sync_state, /1 commanded pending/)
	advance(2400)
	assert(x.pendingFields.has('input:41:level'))
	assert(x.commandedFaders.has(41))
	assert.equal(logs.filter((m) => m.includes('CH41: no MIDI echo')).length, 1)
	advance(1000)
	assert.equal(logs.filter((m) => m.includes('CH41: no MIDI echo')).length, 1)
	assert(x.adjustFader(41, 1))
	const latest = x.unverifiedTargets.get(41).sentAt
	assert(latest > second)
	console.log('PASS latest-command quiet window, single verification, commanded not confirmed, consecutive Raise/Lower')
	// A read requested before latest write must not replace it. A fresh mismatching result must reconcile it.
	x.activeFields.set('input:41:level', Infinity)
	x.pendingFields.delete('input:41:level')
	x.applyVerifiedField(level, 0x7900, latest - 1)
	assert.equal(x.unverifiedTargets.get(41).sentAt, latest)
	advance(3100)
	assert(x.pendingFields.has('input:41:level'))
	x.applyVerifiedField(level, 0x8000, at() + 1)
	assert(!x.unverifiedTargets.has(41))
	assert(!x.commandedFaders.has(41))
	assert(x.initializedFaders.has(41))
	assert.equal(vars.gld_faders_known, '1')
	assert(!x.pendingFields.has('input:41:level'))
	assert(x.production.faderMismatches > 0)
	console.log('PASS older in-flight read cannot overwrite newer command; fresh mismatch reconciles, no replay')
	advance(5)
	x.sendExtraRelative('dca', 1, 1)
	const dFirst = x.stripPending().get('DCA 1').firstAt
	advance(2500)
	x.sendExtraRelative('dca', 1, 1)
	advance(700)
	assert.equal(x.observedStripMidi.get('DCA 1').source, 'commanded')
	assert(!x.pendingFields.has('dca:1:level'))
	advance(2500)
	assert(x.pendingFields.has('dca:1:level'))
	assert.equal(x.stripPending().get('DCA 1').firstAt, dFirst)
	x.applyVerifiedField(dca, 0x8100, at() + 1)
	assert.equal(x.observedStripMidi.get('DCA 1').source, 'AH-Net')
	assert(!x.stripPending().has('DCA 1'))
	assert(!x.pendingFields.has('dca:1:level'))
	console.log('PASS DCA latest-command timing, provisional source, readback reconciliation')
	// Pending mute cannot authorize inverse action; current physical echo resolves it.
	advance(5)
	await x.toggleMute('input', 38)
	assert.equal(x.getMuteState('input', 38), undefined)
	assert(x.muteWriteAt.has('input:38'))
	await sleep(30)
	const mutedBytes = bytes()
	await x.toggleMute('input', 38)
	await sleep(30)
	assert.equal(bytes(), mutedBytes)
	assert(x.pendingFields.has('input:38:mute'))
	x.applyVerifiedField(mute, 0, at() + 1)
	assert.equal(x.getMuteState('input', 38), false)
	assert(!x.muteWriteAt.has('input:38'))
	assert(!x.pendingFields.has('input:38:mute'))
	console.log('PASS retained observed mute toggles; pending inverse blocked until readback')
	// Hard budget cannot be extended by repeated presses. No automatic writes after it expires.
	advance(10)
	assert(x.adjustFader(41, 1))
	x.sendExtraRelative('dca', 1, 1)
	const start = x.pendingWriteAt.get(41)
	for (let i = 0; i < 8; i++) {
		advance(5000)
		assert(x.adjustFader(41, 1))
		x.sendExtraRelative('dca', 1, 1)
	}
	await sleep(30)
	const beforeExpire = bytes()
	advance(5100)
	assert(at() - start >= 45000)
	assert(!x.commandedFaders.has(41))
	assert(x.stripPending().get('DCA 1').expired)
	assert.equal(x.adjustFader(41, 1), false)
	x.sendExtraRelative('dca', 1, 1)
	await sleep(30)
	assert.equal(bytes(), beforeExpire)
	assert.equal(vars.input_41_live_db, 'unknown')
	assert.equal(x.getMixerHealth().detail, 'Unverified fader position')
	console.log('PASS hard 45s budget cannot be extended by repeated presses; no write after expiry')
	advance(10)
	x.applyVerifiedField(level, 0x8000, at())
	x.applyVerifiedField(dca, 0x8000, at())
	x.applyVerifiedField(mute, 1, at())
	advance(600001)
	assert(!x.initializedFaders.has(41))
	assert(!x.confirmedDcaPositions.has('DCA 1'))
	assert.equal(x.getMuteState('input', 38), undefined)
	assert.equal(vars.gld_mutes_known, '0')
	assert.equal(x.adjustFader(41, 1), false)
	console.log('PASS 10-minute hard observation expiration, accurate mute coverage, no blind adjustment')
	advance(10)
	x.applyVerifiedField(level, 0x8000, at())
	advance(10)
	assert(x.adjustFader(41, 1))
	advance(10)
	x.applyVerifiedField(level, undefined, at())
	assert(!x.commandedFaders.has(41))
	assert(!x.unverifiedTargets.has(41))
	assert.equal(x.adjustFader(41, 1), false)
	assert.match(vars.input_41_sync_status, /unverified raw/)
	console.log('PASS uncalibrated read drops provisional estimate without automatic retry')
	advance(10)
	x.applyVerifiedField(level, 0x8000, at())
	advance(10)
	assert(x.adjustFader(41, 1))
	x.applyVerifiedField(dca, 0x8000, at())
	x.applyVerifiedField(mute, 1, at())
	advance(10)
	x.handleIncomingMidi(Buffer.from([0xb0, 0x63, 0x49, 0xb0, 0x62, 0x17, 0xb0, 0x06, 99]))
	assert(x.confirmedFaders.has(42))
	x.ahnetLocked = true
	x.invalidateDerivedState()
	assert(!x.commandedFaders.has(41))
	assert(!x.confirmedDcaPositions.has('DCA 1'))
	assert.equal(x.getMuteState('input', 38), undefined)
	assert(x.confirmedFaders.has(42))
	assert(!x.unverifiedTargets.size)
	assert.equal(x.adjustFader(41, 1), false)
	console.log('PASS protection fault discards AH-Net and provisional state, preserves actual MIDI feedback')
	x.ahnetLocked = false
	advance(10)
	x.applyVerifiedField(level, 0x8000, at())
	x.applyVerifiedField(mute, 1, at())
	advance(10)
	assert(x.adjustFader(41, 1))
	const epoch = x.cacheEpoch
	x.resetMidiState()
	assert(x.cacheEpoch > epoch)
	assert.equal(x.getMuteState('input', 38), undefined)
	assert.equal(x.confirmedFaders.size, 0)
	assert.equal(x.pendingWriteAt.size, 0)
	assert.equal(x.pendingFields.size, 0)
	assert.equal(x.commandedFaders.size, 0)
	console.log('PASS scene/reconnect reset clears all observed/provisional state and pending verification')
} finally {
	Date.now = realNow
	x.ahnetRunning = false
	await x.destroy()
	peer?.destroy()
	await new Promise((r) => midi.close(r))
	fs.rmSync(home, { recursive: true, force: true })
}
