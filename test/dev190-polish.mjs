import assert from 'node:assert/strict'
import ModuleInstance from '../dist/main.js'
import { normalizeConfig, GetConfigFields } from '../dist/config.js'
import { UpdateFeedbacks } from '../dist/feedbacks.js'
import { UpdateActions } from '../dist/actions.js'
import { UpdatePresets } from '../dist/presets.js'
import { UpdateVariableDefinitions } from '../dist/variables.js'

const x = new ModuleInstance({ _isInstanceContext: true, id: 'dev190-polish' })
let feedbacks,
	actions,
	presets,
	sections,
	variables,
	values = {},
	logs = []
const config = normalizeConfig({
	host: '127.0.0.1',
	service_song1: '60',
	service_song2: '61',
	service_label_song1: 'Opening Song',
	protectedScenes: '58',
	blankStoreTemplate: 58,
})
Object.assign(x, {
	config,
	log: (level, message) => logs.push([level, message]),
	setFeedbackDefinitions: (v) => (feedbacks = v),
	setActionDefinitions: (v) => (actions = v),
	setPresetDefinitions: (s, p) => {
		sections = s
		presets = p
	},
	setVariableDefinitions: (v) => (variables = v),
	setVariableValues: (v) => Object.assign(values, v),
	checkFeedbacks: () => {},
	isMixerOnline: () => true,
	getLastSceneForButtons: () => 60,
})
UpdateFeedbacks(x)
UpdateActions(x)
UpdatePresets(x)
UpdateVariableDefinitions(x)
const draw = (role, slot = 'song1') =>
	feedbacks.operation_progress.callback({
		options: { role, slot, dynamicLabel: slot === 'song1' ? 'Live Song Title' : '' },
		image: { width: 72, height: 72 },
	})
const active = (slot) => feedbacks.service_button_active.callback({ options: { slot } })
for (const syncLabel of ['SYNCED', 'TARGETED READ']) {
	x.syncLabel = syncLabel
	assert.equal(draw('slot').text, 'Live Song Title')
	assert.equal(draw('slot', 'song2').text, 'SCENE 3')
	assert.equal(draw('sync').text, 'SYNC ALL')
	assert.equal(active('song1'), true)
	assert.equal(active('song2'), false)
	assert(!('bgcolor' in draw('slot'))) // preserve active green/custom color
}
assert.equal(feedbacks.service_button_active.defaultStyle.bgcolor, 0x247449)
assert.equal(values.gld_recall_sync_label, 'NOT SYNCED')
x.publishSyncLabel('SYNCED')
assert.equal(values.gld_recall_sync_label, 'SYNCED')
console.log(
	'PASS successful full/targeted reads show only the live song title; active color and legacy sync variable preserved',
)
x.syncLabel = 'SYNC 40%'
assert.match(draw('slot').text, /SYNC 40%/)
assert(draw('slot').imageBuffer)
assert(draw('sync').imageBuffer)
for (const label of ['NOT SYNCED', 'PARTIAL 131/132', 'AH-NET PAUSED', 'RECOVERY QUEUED', 'SYNC FAILED']) {
	x.syncLabel = label
	assert(draw('slot').text.includes(label))
	assert(draw('sync').text.includes(label))
}
x.isMixerOnline = () => false
assert.equal(draw('slot').text, 'Live Song Title\nOFFLINE')
assert.equal(draw('slot').bgcolor, 0x96333b)
assert.match(draw('copy').text, /OFFLINE/)
x.isMixerOnline = () => true
x.config.protectedReadback = false
assert.equal(draw('slot').text, 'Live Song Title\nMIDI ONLY')
assert.match(draw('copy').text, /PAUSED/)
assert.equal(draw('sync').text, 'SYNC\nOFF')
x.config.protectedReadback = true
console.log('PASS real progress bars, partial/paused/recovery warnings, offline red and MIDI-only status')
x.syncLabel = 'SYNCED'
x.lastFullSyncAt = Date.now()
x.lastSyncCoverage = '132/132'
x.persistentLive = () => true
assert.equal(x.getMixerHealth().title, 'GLD READY')
assert.equal(x.getMixerHealth().color, 0x247449)
x.ahnetLocked = true
assert.equal(x.getMixerHealth().title, 'GLD DEGRADED')
x.ahnetLocked = false
x.isMixerOnline = () => false
assert.equal(x.getMixerHealth().title, 'GLD OFFLINE')
x.isMixerOnline = () => true
console.log('PASS optional health key distinguishes ready, degraded and offline')
assert.equal(Object.keys(actions).length, 28)
assert('gld_recall_sync_label' in variables)
assert.equal(presets.service_smart_song1.feedbacks.at(-1).feedbackId, 'operation_progress')
assert.equal(presets.service_smart_song1.steps[0].down[0].actionId, 'serviceContextPress')
assert.equal(GetConfigFields().find((f) => f.id === 'protectedReadback').default, true)
assert.equal(
	normalizeConfig({
		...config,
		protectedReadback: false,
		autoChannelNames: false,
		autoSceneReadback: false,
		enableServicePartialStore: false,
	}).protectedReadback,
	false,
)
assert.equal(
	normalizeConfig({
		...config,
		protectedReadback: false,
		autoChannelNames: false,
		autoSceneReadback: false,
		enableServicePartialStore: false,
	}).autoChannelNames,
	false,
)
assert(sections.find((s) => s.id === 'utilities').definitions[0].presets.every((id) => !id.includes('dev')))

assert(!('dev134_audit' in presets || 'dev126_full_snapshot' in presets))
for (const [id, action] of Object.entries(actions)) {
	assert.doesNotMatch(id + ' ' + action.name, /diagnostic|archived|audit|59|ZZ ·|storeScene|restoreSceneBackup/i)
}
for (const preset of Object.values(presets))
	for (const step of preset.steps ?? [])
		for (const action of [...(step.down ?? []), ...(step.up ?? [])]) assert(action.actionId in actions, action.actionId)
assert(!logs.some(([, text]) => text.includes('DISPLAY callback')))
console.log(
	'PASS 28 public actions, existing smart preset IDs, no internal actions or dangling presets, no render logging, legacy config opt-outs retained',
)
