import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ModuleInstance from '../dist/main.js'
import { normalizeConfig } from '../dist/config.js'
import { UpdateActions } from '../dist/actions.js'
import { UpdateFeedbacks } from '../dist/feedbacks.js'
import { UpdatePresets } from '../dist/presets.js'
import { FADE_PRESETS, customFade, adjustFade, fadeImage, protectedFadeBatch } from '../dist/scene-fade.js'
import { sceneFingerprint, loadSceneBackup } from '../dist/scene-backup.js'
import { attachPersistent, detachPersistent, protectedState } from '../dist/protected-read.js'
import { pendingSceneWrite } from '../dist/protected-scene-write.js'
import { createPeer, delay } from './dev189-peer.mjs'
const image = (n) => ({
	scene: [Buffer.alloc(320, n), ...Array.from({ length: 4 }, () => Buffer.alloc(15000, n)), Buffer.alloc(4000, n)],
	filter: Buffer.alloc(1240, n),
})
for (const raw of [0, 0x030c, 0x0528, 0x0a14, 0x1400]) {
	const a = image(66),
		before = sceneFingerprint(a),
		b = fadeImage(a, raw)
	assert(FADE_PRESETS.some((p) => p.raw === raw))
	assert.equal(b.scene[0].readUInt16BE(314), raw)
	assert.deepEqual(b.scene[0].subarray(0, 314), a.scene[0].subarray(0, 314))
	assert.deepEqual(b.scene[0].subarray(316), a.scene[0].subarray(316))
	assert.deepEqual(b.scene.slice(1), a.scene.slice(1))
	assert.deepEqual(b.filter, a.filter)
	assert.equal(sceneFingerprint(a), before)
}
assert.throws(() => fadeImage(image(61), 0x1432), /Unsupported/)
console.log('PASS all five physical evidence values, exactly two writable bytes, no mutation of original')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev192-'))
process.env.HOME = home
const host = '127.0.0.1',
	originals = new Map([
		[59, image(59)],
		[60, image(60)],
		[61, image(61)],
	]),
	peer = await createPeer({ host, port: 51321, scenes: new Map(originals) }),
	logs = []
const x = new ModuleInstance({ _isInstanceContext: true, id: 'dev192' })
const owner = attachPersistent(
	x.session(host),
	(m) => logs.push(m),
	(m) => logs.push(m),
	() => {},
)
const socket = {}

let a, f, p
Object.assign(x, {
	config: normalizeConfig({
		host,
		enableExperimentalFade: true,
		service_walkIn: '61',
		service_song1: '59',
		service_song2: '60',
		service_song3: '62',
		service_label_song1: 'SONG 1',
		protectedScenes: '61',
	}),
	log: (_l, m) => logs.push(m),
	setVariableValues: () => {},
	setActionDefinitions: (z) => (a = z),
	setFeedbackDefinitions: (z) => (f = z),
	setPresetDefinitions: (_s, z) => (p = z),
	checkFeedbacks: () => {},
	isMixerOnline: () => true,
	getConnectedSocket: () => socket,
	wakeReadScheduler: () => {},
	stopAllFaderHolds: () => {},
	publishHealth: () => {},
})
x.productionStats().connectedAt = Date.now() - 16000
UpdateActions(x)
UpdateFeedbacks(x)
UpdatePresets(x)
const action = async (id, options = {}) => a[id].callback({ options }),
	slot = async (slot) => action('serviceContextPress', { slot }),
	fade = () => action('serviceFadeButton'),
	draw = (role, slot = 'song1') =>
		f.operation_progress.callback({ options: { role, slot }, image: { width: 72, height: 72 } })
const wait = async () => {
	for (let i = 0; i < 500 && x.sceneWriteBusy; i++) await delay(10)
	assert(!x.sceneWriteBusy, logs.slice(-30).join('\n'))
}
try {
	await owner.scene(59, () => true)
	assert(owner.healthy)
	assert.equal(p.service_fade.steps[0].down[0].actionId, 'serviceFadeButton')
	assert.equal(Object.keys(a).length, 28)
	assert.equal(draw('fade').text, 'SET\nCROSSFADE\nDURATION')
	assert(draw('fade').imageBuffer)
	assert.equal(draw('fade').alignment, 'center:bottom')
	await fade()
	assert.match(draw('slot', 'song1').text, /SET SONG 1\nCROSSFADE/)
	assert.equal(
		x.getServiceMode(),
		'fade_select',
		JSON.stringify({ logs, config: x.config, stopping: x.stopping, locked: x.ahnetLocked }),
	)
	await slot('walkIn')
	assert.match(draw('slot', 'walkIn').text, /PROTECTED/)
	await slot('song1')
	await slot('song2')
	assert.match(draw('slot', 'song2').text, /SELECTED/)
	assert.equal(peer.stats.uploads.length, 0)
	await fade()
	assert.equal(x.getServiceMode(), 'fade_duration')
	assert.equal(draw('slot', 'walkIn').text, 'NONE')
	x.config.enableExperimentalFade = false
	assert.match(draw('slot', 'song1').text, /OPT-IN/)
	assert.match(draw('slot', 'walkOut').text, /OPT-IN/)
	await slot('song1')
	await slot('walkOut')
	assert.equal(x.getServiceMode(), 'fade_duration')
	assert.equal(peer.stats.uploads.length, 0)
	x.config.enableExperimentalFade = true
	assert.equal(draw('slot', 'song3').text, '~5s')
	await slot('extra2')
	assert.equal(x.getServiceMode(), 'fade_select')
	await fade()
	await slot('song3')
	await wait()
	assert.equal(x.getServiceMode(), 'recall', logs.slice(-30).join('\n'))
	assert.deepEqual(peer.stats.uploads, [59, 60])
	for (const d of [59, 60])
		assert.equal(sceneFingerprint(peer.scenes.get(d)), sceneFingerprint(fadeImage(originals.get(d), 0x0528)))
	assert.equal(peer.stats.connections, 1)
	assert.equal(x.getUndoState().status, 'ready')
	await fade()
	assert.equal(x.getUndoState().status, 'confirm')
	await fade()
	assert.equal(x.getUndoState().status, 'verified')
	for (const d of [59, 60]) assert.equal(sceneFingerprint(peer.scenes.get(d)), sceneFingerprint(originals.get(d)))
	console.log(
		'PASS smart buttons, protected selection, Back, multi-scene verified fade, one connection, two-press Undo restores original images',
	)
	// Custom is draft-only until Apply; both targets survive Back and duration selection.
	assert.equal(customFade(0).raw, 0)
	assert.equal(customFade(1).raw, 0x0032)
	assert.equal(customFade(3).raw, 0x0132)
	assert.equal(customFade(40).raw, 0x1400)
	assert.throws(() => customFade(41))
	assert.throws(() => customFade(1.5))
	assert.equal(adjustFade(0, -1), 0)
	assert.equal(adjustFade(40, 1), 40)
	for (let i = 0; i <= 40; i++) {
		const c = customFade(i)
		assert.equal(fadeImage(image(61), c.raw).scene[0].readUInt16BE(314), c.raw)
	}
	await fade() // acknowledge prior undo result
	if (x.getServiceMode() === 'recall') await fade()
	await slot('song1')
	await slot('song2')
	await fade()
	assert.equal(draw('slot', 'song1').text, '1s')
	assert.equal(draw('slot', 'message').text, '15s')
	assert.equal(draw('slot', 'walkOut').text, 'CUSTOM')
	await slot('walkOut')
	assert.equal(x.getServiceMode(), 'fade_custom')
	assert.match(draw('slot', 'song1').text, /5.0s/)
	const beforeCustom = peer.stats.uploads.length
	await slot('song2')
	assert.match(draw('slot', 'song1').text, /5.5s/)
	await slot('walkIn')
	assert.match(draw('slot', 'song1').text, /5.0s/)
	for (let i = 0; i < 45; i++) await slot('walkIn')
	assert.match(draw('slot', 'song1').text, /0.0s/)
	assert.equal(draw('slot', 'walkIn').bgcolor, 0x383838)
	for (let i = 0; i < 45; i++) await slot('song2')
	assert.match(draw('slot', 'song1').text, /20.0s/)
	assert.equal(draw('slot', 'song2').bgcolor, 0x383838)
	for (let i = 0; i < 37; i++) await slot('walkIn')
	assert.match(draw('slot', 'song1').text, /1.5s/)
	await slot('hosting')
	assert.equal(x.getServiceMode(), 'fade_duration')
	await slot('walkOut')
	assert.match(draw('slot', 'song1').text, /1.5s/)
	assert.equal(peer.stats.uploads.length, beforeCustom)
	await slot('song3')
	await wait()
	assert.equal(x.getServiceMode(), 'recall')
	assert.deepEqual(peer.stats.uploads.slice(beforeCustom), [59, 60])
	for (const d of [59, 60])
		assert.equal(sceneFingerprint(peer.scenes.get(d)), sceneFingerprint(fadeImage(originals.get(d), 0x0132)))
	await fade()
	await fade()
	for (const d of [59, 60]) assert.equal(sceneFingerprint(peer.scenes.get(d)), sceneFingerprint(originals.get(d)))
	console.log(
		'PASS timer RGB icon, dynamic selection text, 7 presets, 41 custom durations, 0.5 draft steps, limits, Back, multi-scene Apply, Undo',
	)
	await fade()
	if (x.getServiceMode() === 'recall') await fade()
	await slot('song1')
	await fade()
	await slot('walkOut')
	await slot('song2')
	const cancelCount = peer.stats.uploads.length
	await fade()
	assert.equal(x.getServiceMode(), 'recall')
	assert.equal(peer.stats.uploads.length, cancelCount)
	await fade()
	await slot('song1')
	await fade()
	await slot('walkOut')
	x.invalidatePendingSceneSelection()
	assert.equal(x.getServiceMode(), 'recall')
	assert.equal(peer.stats.uploads.length, cancelCount)
	console.log('PASS custom Cancel and scene invalidation make no writes')
	await assert.rejects(
		protectedFadeBatch(
			x.session(host),
			[59, 62],
			0x030c,
			() => {},
			() => true,
		),
		/blank/,
	)
	assert.deepEqual(peer.stats.uploads, [59, 60, 59, 60, 59, 60, 59, 60])
	console.log('PASS all-destination preflight refuses blank before any upload')
	await protectedFadeBatch(
		x.session(host),
		[59],
		0,
		() => {},
		() => true,
	)
	const uploads = peer.stats.uploads.length
	await protectedFadeBatch(
		x.session(host),
		[59],
		0,
		() => {},
		() => true,
	)
	assert.equal(peer.stats.uploads.length, uploads)
	console.log('PASS repeat same duration causes no additional write')
	peer.mismatch()
	await assert.rejects(
		protectedFadeBatch(
			x.session(host),
			[61],
			0x0a14,
			() => {},
			() => true,
		),
		/WRITE MAY HAVE OCCURRED/,
	)
	const pending = pendingSceneWrite(x.session(host))
	assert(pending)
	assert.equal(
		sceneFingerprint(loadSceneBackup(x.session(host), pending.backupId).image),
		sceneFingerprint(originals.get(61)),
	)
	assert(protectedState(x.session(host)).fault)
	console.log('PASS fade verification mismatch preserves original backup and latches protection')
} finally {
	x.clearSelectionIdle()
	x.clearFadeResult()
	x.clearUndoArm()
	x.clearUndoResult()
	await detachPersistent(x.session(host), owner)
	await peer.close()
	fs.rmSync(home, { recursive: true, force: true })
}
