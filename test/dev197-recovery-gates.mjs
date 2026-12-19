import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import ModuleInstance from '../dist/main.js'
import { channelNamePlan } from '../dist/channel-names.js'
import { syncPlan } from '../dist/fast-sync.js'
import { protectedState, suspendHost, protectionDelay } from '../dist/protected-read.js'
import { backupDirectory } from '../dist/scene-backup.js'
import { createPeer, delay } from './dev189-peer.mjs'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gld197-gates-'))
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
const until = async (f, ms = 10000) => {
	const end = Date.now() + ms
	while (!f() && Date.now() < end) await delay(20)
	assert(f())
}
try {
	for (const mode of ['midi-first', 'restart', 'pending', 'legacy']) {
		const host = '127.0.0.1'
		process.env.HOME = fs.mkdtempSync(path.join(home, 'case-'))
		let gl,
			socket,
			midiTx = 0,
			logs = []
		const midi = net.createServer((s) => {
			socket = s
			s.on('error', () => {})
			s.on('data', (b) => (midiTx += b.length))
		})
		await new Promise((r) => midi.listen(0, host, r))
		const x = new ModuleInstance({ _isInstanceContext: true, id: 'dev197-' + mode })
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
			if (mode === 'midi-first') gl = await createPeer({ host, port: 51321, values })
			else suspendHost(host, 'DEV189 unexpected TCP FIN', mode !== 'legacy')
			if (mode === 'pending') {
				const dir = backupDirectory(host)
				fs.mkdirSync(dir, { recursive: true })
				fs.writeFileSync(
					path.join(dir, 'pending-write.json'),
					JSON.stringify({ host, destination: 61, backupId: 'test', expected: 'a'.repeat(64) }),
				)
			}
			await x.init({
				host,
				port: midi.address().port,
				enableServicePartialStore: false,
				mainMixIndex: 11,
				subMixIndex: 6,
			})
			await until(() => x.isMixerOnline())
			if (mode === 'midi-first') {
				x.production.connectedAt = Date.now() - 16000
				x.readNotBefore = Date.now()
				x.wakeReadScheduler()
				await until(() => x.getSyncLabel() === 'SYNCED')
				socket.end()
				await until(() => !x.isMixerOnline() && !!x.reconnectTimer)
				gl.idleFin()
				await delay(100)
				assert(!protectedState(host).fault)
				console.log('PASS MIDI-first power-off is graceful and schedules ordinary cautious reconnect without any latch')
			} else {
				x.autoRecoveryStableMs = 100
				x.production.connectedAt = Date.now() - 61000
				await delay(150)
				x.nextAutoRecoveryCheck = 0
				await x.maybeAutoRecover()
				if (mode === 'restart') {
					assert(!protectedState(host).fault)
					assert(protectedState(host).lastAutoRecovery)
					assert(protectionDelay(host) > 34000)
					assert(!x.ahnetLocked)
					console.log(
						'PASS new module instance resumes durable eligible idle shutdown without manual action, full cooldown retained',
					)
				} else {
					assert(protectedState(host).fault)
					assert(x.ahnetLocked)
					assert.equal(x.getSyncLabel(), 'AH-NET PAUSED')
					if (mode === 'pending') {
						await x.recoverProtection('RECOVER')
						assert(protectedState(host).fault)
						console.log('PASS pending scene journal blocks both automatic and explicit generic recovery')
					} else console.log('PASS unclassified legacy fault requires explicit recovery')
				}
			}
			assert.equal(midiTx, 0)
		} finally {
			await x.destroy()
			socket?.destroy()
			await new Promise((r) => midi.close(r))
			if (gl) await gl.close()
		}
	}
} finally {
	fs.rmSync(home, { recursive: true, force: true })
}
