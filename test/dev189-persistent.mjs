import assert from 'node:assert/strict'
import { PersistentTransport } from '../dist/persistent-transport.js'
import { sceneFingerprint } from '../dist/scene-backup.js'
import { createPeer, delay } from './dev189-peer.mjs'
const image = (n) => ({
	scene: [Buffer.alloc(320, n), ...Array.from({ length: 4 }, () => Buffer.alloc(15000, n)), Buffer.alloc(4100, n)],
	filter: Buffer.alloc(1240, n),
})
const plan = [
		{
			name: 'Input Mixer',
			fields: [
				{ parameter: 0x1624, width: 2 },
				{ parameter: 0x1625, width: 2 },
				{ parameter: 0x1690, width: 1 },
			],
		},
	],
	values = () =>
		new Map([
			[
				'Input Mixer',
				new Map([
					[0x1624, Buffer.from('8000', 'hex')],
					[0x1625, Buffer.from('7893', 'hex')],
					[0x1690, Buffer.from([0])],
				]),
			],
		])
const open = async (opts = {}) => {
	const peer = await createPeer({
		values: values(),
		scenes: new Map([
			[58, image(58)],
			[59, image(59)],
		]),
		fragment: true,
		...opts,
	})
	let lock = 0,
		closes = 0,
		faults = [],
		updates = [],
		logs = []
	const engine = new PersistentTransport(
		peer.host,
		{
			acquire: async () => {
				assert.equal(lock, 0)
				lock++
				return () => {
					lock--
				}
			},
			fault: (r) => faults.push(r),
			closed: () => closes++,
			log: (m) => logs.push(m),
			update: (...x) => updates.push(x),
		},
		peer.port,
		1000,
		1000,
	)
	return {
		peer,
		engine,
		faults,
		updates,
		logs,
		verify: () => {
			assert.equal(lock, 0)
			assert.equal(closes, 1)
		},
	}
}
const read = async (t) =>
	t.engine.readMany(
		plan,
		() => true,
		() => {},
	)
{
	const t = await open()
	try {
		const first = await read(t)
		assert.equal(first.values.get('Input Mixer').size, 3)
		assert(t.engine.healthy)
		assert.equal(t.peer.stats.subscriptions, 3)
		assert.equal(t.peer.stats.connections, 1)
		const before = t.engine.observation('Input Mixer', 0x1624).at
		await delay(20)
		t.peer.emit('Input Mixer', 0x1624, Buffer.from('7a3e', 'hex'))
		await delay(20)
		const second = await read(t)
		assert.equal(second.values.get('Input Mixer').get(0x1624).toString('hex'), '7a3e')
		assert(t.engine.observation('Input Mixer', 0x1624).at > before)
		assert.equal(t.peer.stats.subscriptions, 3)
		assert.equal(t.peer.stats.duplicates, 0)
		assert(t.updates.some((x) => x[4]))
		console.log(
			'PASS capture-derived port negotiation, manager, paired subscriptions, fragmented hello, unsolicited update and cache reuse',
		)
		const a = await t.engine.scene(58, () => true)
		assert.equal(sceneFingerprint(a), sceneFingerprint(image(58)))
		await assert.rejects(
			t.engine.scene(
				59,
				() => true,
				() => {
					throw Error('preflight refused')
				},
			),
			/preflight refused/,
		)
		assert.equal(t.faults.length, 0)
		assert(t.engine.healthy)
		await t.engine.scene(
			59,
			() => true,
			() => a,
		)
		const b = await t.engine.scene(59, () => true)
		assert.equal(sceneFingerprint(a), sceneFingerprint(b))
		assert.deepEqual(t.peer.stats.uploads, [59])
		assert.equal(t.peer.stats.connections, 1)
		console.log(
			'PASS same-session scene reads, nonfatal preflight refusal, acknowledged upload, fresh verification, one TCP',
		)
		const start = Date.now()
		await delay(38000)
		assert(t.engine.healthy)
		assert.equal(t.peer.stats.connections, 1)
		assert(t.peer.stats.heartbeats >= 38)
		assert.equal(t.peer.stats.subscriptions, 3)
		console.log(
			'PASS real ' +
				(Date.now() - start) +
				'ms idle beyond 30-second threshold; heartbeats=' +
				t.peer.stats.heartbeats +
				'; no duplicate reads or reconnects',
		)
		await t.engine.close()
		assert.equal(t.peer.stats.byes, 1)
		assert.equal(t.peer.stats.patchDisconnects, 1)
		assert.equal(t.faults.length, 0)
		t.verify()
		console.log('PASS explicit Patch Manager disconnect + BYE, lock released')
	} finally {
		await t.engine.close()
		await t.peer.close()
	}
}
{
	const t = await open()
	try {
		await read(t)
		t.peer.heartbeatEnabled(false)
		await delay(5200)
		assert.equal(t.engine.healthy, false)
		assert.equal(t.faults.length, 1)
		assert.match(t.faults[0], /heartbeat/)
		await assert.rejects(read(t))
		assert.equal(t.peer.stats.connections, 1)
		t.verify()
		console.log('PASS missing heartbeat closes session, faults once, no reconnect or stale reads')
	} finally {
		await t.engine.close()
		await t.peer.close()
	}
}
{
	const t = await open({ missing: new Set(['Input Mixer:' + 0x1625]) })
	try {
		const r = await read(t)
		assert.equal(r.values.get('Input Mixer').size, 2)
		assert(t.engine.healthy)
		assert.equal(t.faults.length, 0)
		await read(t)
		assert.equal(t.peer.stats.subscriptions, 3)
		t.peer.malformed()
		await delay(40)
		assert.equal(t.faults.length, 1)
		assert(!t.engine.healthy)
		await assert.rejects(read(t))
		console.log('PASS missing field stays unknown without retry/latch; malformed frame trips circuit breaker')
	} finally {
		await t.engine.close()
		await t.peer.close()
	}
}
