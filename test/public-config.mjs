import assert from 'node:assert/strict'
import { normalizeConfig, GetConfigFields } from '../dist/config.js'
import ModuleInstance from '../dist/main.js'
assert.equal(normalizeConfig({}).host, '')
assert.equal(normalizeConfig({}).enableExperimentalFade, false)
assert.equal(normalizeConfig({ enableExperimentalFade: true }).enableExperimentalFade, true)
assert.equal(normalizeConfig({ host: ' 192.0.2.10 ' }).host, '192.0.2.10')
assert.equal(GetConfigFields().find((f) => f.id === 'host').default, '')
const instance = new ModuleInstance({ _isInstanceContext: true, id: 'public-config' })
let statuses = []
Object.assign(instance, {
	config: normalizeConfig({}),
	log: () => {},
	updateStatus: (...args) => statuses.push(args),
	setVariableValues: () => {},
	checkFeedbacks: () => {},
})
await instance.connect()
assert.equal(instance.socket, undefined)
assert.equal(instance.persistentOwner, undefined)
assert(statuses.some((s) => s[1] === 'Enter the mixer IPv4 address'))
await instance.destroy()
console.log('PASS unconfigured module does not open mixer sockets; explicit IPv4 preserved')
