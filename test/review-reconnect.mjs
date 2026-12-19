import assert from 'node:assert/strict'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import ModuleInstance from '../dist/main.js'
import { InstanceStatus } from '@companion-module/base'
const host = '127.0.0.1',
	home = fs.mkdtempSync(path.join(os.tmpdir(), 'gld-review-'))
process.env.HOME = home
const reservation = net.createServer()
await new Promise((r) => reservation.listen(0, host, r))
const port = reservation.address().port
await new Promise((r) => reservation.close(r))
let status,
	peer,
	server,
	received = 0
const x = new ModuleInstance({ _isInstanceContext: true, id: 'review-reconnect' })
Object.assign(x, {
	log: () => {},
	setVariableValues: () => {},
	setActionDefinitions: () => {},
	setFeedbackDefinitions: () => {},
	setPresetDefinitions: () => {},
	setVariableDefinitions: () => {},
	checkFeedbacks: () => {},
	updateStatus: (s, m) => {
		status = { s, m }
	},
})
async function until(pred) {
	for (let i = 0; i < 200; i++) {
		if (pred()) return
		await sleep(10)
	}
	throw Error('timed out waiting for test state')
}
// Fire the actual scheduled retry callback early, rather than wait many real minutes.
function advance() {
	const timer = x.reconnectTimer
	const callback = timer._onTimeout
	clearTimeout(timer)
	callback()
}
try {
	await x.init({
		host,
		port,
		protectedReadback: false,
		autoConnectReadback: false,
		autoSceneReadback: false,
		autoChannelNames: false,
	})
	for (const delay of [5000, 10000, 20000, 40000, 60000, 60000, 60000, 60000]) {
		await until(() => x.reconnectTimer !== undefined)
		assert.equal(x.reconnectTimer._idleTimeout, delay)
		assert.equal(status.s, InstanceStatus.ConnectionFailure)
		assert.match(status.m, new RegExp(`retrying in ${delay / 1000} seconds`))
		assert(!x.isMixerOnline())
		if (delay === 60000 && x.reconnectFailures !== 4) throw Error('retry counter not capped')
		advance()
	}
	await until(() => x.reconnectTimer !== undefined)
	server = net.createServer((s) => {
		peer = s
		s.on('data', (b) => (received += b.length))
		s.on('error', () => {})
	})
	await new Promise((r) => server.listen(port, host, r))
	advance()
	await until(() => x.isMixerOnline())
	assert.equal(status.s, InstanceStatus.Ok)
	assert.equal(x.reconnectFailures, 0)
	assert.equal(received, 0)
	console.log(
		'PASS actual refused MIDI socket retries beyond old limit, 60s cap, late mixer connection, counter reset, no mixer writes',
	)
	peer.end()
	await until(() => x.reconnectTimer !== undefined)
	assert.equal(x.reconnectTimer._idleTimeout, 35000)
	assert.match(status.m, /retrying in 35 seconds/)
	advance()
	await until(() => x.isMixerOnline())
	peer.end()
	await until(() => status.s === InstanceStatus.ConnectionFailure)
	assert(!x.reconnectTimer)
	assert.match(status.m, /Automatic reconnect disabled.*repeated disconnects.*disable and re-enable/)
	console.log('PASS established idle retry and repeated-loss circuit breaker report distinct actionable statuses')
} finally {
	await x.destroy()
	assert(!x.reconnectTimer)
	peer?.destroy()
	if (server) await new Promise((r) => server.close(r))
	fs.rmSync(home, { recursive: true, force: true })
}
