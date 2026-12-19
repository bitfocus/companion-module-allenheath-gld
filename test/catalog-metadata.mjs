import assert from 'node:assert/strict'
import ModuleInstance from '../dist/main.js'
import { normalizeConfig } from '../dist/config.js'
import { channelNamePlan, CHANNEL_CATALOG_UNAVAILABLE } from '../dist/channel-names.js'
const x = new ModuleInstance({ _isInstanceContext: true, id: 'catalog-metadata' })
let vars = {}
Object.assign(x, {
	config: normalizeConfig({ host: '192.0.2.1' }),
	log: () => {},
	setVariableValues: (v) => Object.assign(vars, v),
	checkFeedbacks: () => {},
})
const values = new Map(
	channelNamePlan().map((o) => [
		o.name,
		new Map(o.fields.map((f, i) => [f.parameter, Buffer.from(('CH' + (i + 1)).padEnd(9, '\0'))])),
	]),
)
const dca = channelNamePlan()[1].name
values.delete(dca)
x.acceptChannelNames(values)
assert.equal(vars.gld_channel_names_status, '48/48 INPUTS READ')
const original = vars.gld_channel_catalog
assert.equal(JSON.parse(original).channels.length, 48)
x.invalidateChannelNames()
assert.equal(vars.gld_channel_catalog, original)
values.clear()
x.acceptChannelNames(values)
assert.equal(vars.gld_channel_catalog, original)
x.config = normalizeConfig({ host: '192.0.2.2' })
x.publishChannelNames('NOT READ')
assert.equal(vars.gld_channel_catalog, CHANNEL_CATALOG_UNAVAILABLE)
assert.equal(x.getChannelDisplayLabel('input', 1), 'CH 1')
console.log(
	'PASS partial DCA failure preserves validated inputs, invalid refresh retains timestamp, changing host clears metadata',
)
