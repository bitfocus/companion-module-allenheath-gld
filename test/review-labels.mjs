import assert from 'node:assert/strict'
import ModuleInstance from '../dist/main.js'
import { normalizeConfig, GetConfigFields } from '../dist/config.js'
import { UpdateFeedbacks } from '../dist/feedbacks.js'
import { UpdatePresets } from '../dist/presets.js'
import { resolvedSceneLabel } from '../dist/dynamic-labels.js'
let f, p
const x = new ModuleInstance({ _isInstanceContext: true, id: 'review-labels' })
Object.assign(x, {
	config: normalizeConfig({
		host: '127.0.0.1',
		service_song1: '60',
		service_label_song1: 'Song 1',
		service_dynamic_song1: '$(show:title)',
	}),
	log: () => {},
	setFeedbackDefinitions: (v) => (f = v),
	setPresetDefinitions: (_s, v) => (p = v),
	setVariableValues: () => {},
	checkFeedbacks: () => {},
	isMixerOnline: () => true,
})
UpdateFeedbacks(x)
UpdatePresets(x)
const opt = f.operation_progress.options.find((o) => o.id === 'dynamicLabel')
assert.equal(opt.type, 'textinput')
assert.equal(opt.useVariables, true)
assert.equal(p.service_smart_song1.feedbacks.at(-1).options.dynamicLabel, '$(show:title)')
assert(!GetConfigFields().some((o) => o.id === 'companionVariablePort' || o.id.startsWith('service_dynamic_')))
const draw = (dynamicLabel) =>
	f.operation_progress.callback({ options: { role: 'slot', slot: 'song1', dynamicLabel } }).text
assert.equal(draw('First song'), 'First song')
assert.equal(draw('Next song'), 'Next song')
for (const v of [undefined, '', '$NA', '$(show:title)', 'null', 'undefined']) assert.equal(draw(v), 'Song 1')
assert.equal(resolvedSceneLabel('x'.repeat(40), 'fallback').length, 24)
x.serviceMode = 'copy_source'
assert.equal(draw('New song'), 'COPY FROM\nSong 1\n#60')
x.serviceMode = 'fade_select'
assert.equal(draw('New song'), 'SET Song 1\nCROSSFADE')
assert.equal(x.getServiceScene('song1'), 60)
console.log(
	'PASS native variable-enabled feedback, legacy preset seed, changing resolved value, static fallback and safe selection label',
)
const { UpgradeScripts } = await import('../dist/upgrades.js')
const literal = (value) => ({ isExpression: false, value })
const legacy = {
	id: 'legacy',
	controlId: '1/0/0',
	feedbackId: 'operation_progress',
	options: { role: literal('slot'), slot: literal('song1') },
}
const custom = { ...legacy, id: 'custom', options: { ...legacy.options, dynamicLabel: literal('Manual title') } }
const expression = {
	...legacy,
	id: 'expression',
	options: { ...legacy.options, dynamicLabel: { isExpression: true, value: '42' } },
}
const other = { ...legacy, id: 'other', options: { ...legacy.options, role: literal('copy') } }
const result = UpgradeScripts[0](
	{ currentConfig: x.config },
	{ config: null, secrets: null, actions: [], feedbacks: [legacy, custom, expression, other] },
)
assert.equal(result.updatedFeedbacks.length, 1)
assert.equal(result.updatedFeedbacks[0].id, 'legacy')
assert.deepEqual(result.updatedFeedbacks[0].options.dynamicLabel, literal('$(show:title)'))
assert.equal(legacy.options.dynamicLabel, undefined)
assert.equal(result.updatedConfig, null)
assert.equal(
	UpgradeScripts[0](
		{ currentConfig: x.config },
		{ config: null, secrets: null, actions: [], feedbacks: result.updatedFeedbacks },
	).updatedFeedbacks.length,
	0,
)
console.log(
	'PASS upgrade script migrates saved variable templates to existing smart buttons, preserves custom options, idempotent',
)
