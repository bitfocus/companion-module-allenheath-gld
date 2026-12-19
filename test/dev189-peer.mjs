import net from 'node:net'
import dgram from 'node:dgram'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
const word = (n) => {
	const b = Buffer.alloc(2)
	b.writeUInt16BE(n)
	return b
}
export const frame = (a, b, op, p = Buffer.alloc(0), tag = 2) =>
	Buffer.concat([Buffer.from([0xf0, 0, tag]), word(a), word(b), word(op), word(p.length), p, Buffer.from([0xf7])])
export const HEART = Buffer.from('e0000103e7', 'hex'),
	BYE = Buffer.from('e00003425945e7', 'hex')
/** Loopback peer modeling the observed GLD Editor session framing, not console firmware. */
export async function createPeer({
	host = '127.0.0.1',
	port = 0,
	values = new Map(),
	scenes = new Map(),
	missing = new Set(),
	fragment = false,
} = {}) {
	const stats = {
		connections: 0,
		heartbeats: 0,
		registrations: 0,
		subscriptions: 0,
		duplicates: 0,
		patchReads: 0,
		uploads: [],
		byes: 0,
		patchDisconnects: 0,
		errors: [],
	}
	const udp = dgram.createSocket('udp4')
	await new Promise((r) => udp.bind(0, host, r))
	const udpPort = udp.address().port
	let replyHeart = true,
		clientPort = 0,
		clientAddr = '',
		active,
		dropUpload = false,
		corruptVerify = false,
		managerReady = false
	let peerIds = new Map(),
		peerSubs = new Set()
	udp.on('message', (b, r) => {
		try {
			assert(b.equals(HEART), 'invalid heartbeat')
			assert.equal(r.port, clientPort)
			assert.equal(r.address, clientAddr)
			stats.heartbeats++
			if (replyHeart) udp.send(HEART, r.port, r.address)
		} catch (e) {
			stats.errors.push(String(e))
		}
	})
	const server = net.createServer((sock) => {
		stats.connections++
		active = sock
		let buf = Buffer.alloc(0),
			hello = false,
			target = 0,
			upload,
			filterHeader = false
		const ids = (peerIds = new Map()),
			subs = (peerSubs = new Set())
		managerReady = false
		let pairing = []
		sock.setNoDelay(true)
		sock.on('error', () => {})
		const send = (...b) => {
			if (!sock.destroyed) sock.write(Buffer.concat(b))
		}
		const patchData = (p) => frame(0x0a75, 0x055b, 2, p)
		sock.on('data', (chunk) => {
			try {
				buf = Buffer.concat([buf, chunk])
				if (!hello) {
					if (buf.length < 8) return
					const b = buf.subarray(0, 8)
					assert.equal(b.subarray(0, 5).toString('hex'), 'e000040103')
					assert.equal(b[7], 0xe7)
					clientPort = b.readUInt16BE(5)
					assert(clientPort)
					clientAddr = sock.remoteAddress
					hello = true
					buf = buf.subarray(8)
					const reply = Buffer.concat([Buffer.from('e000040203', 'hex'), word(udpPort), Buffer.from([0xe7])])
					if (fragment) {
						sock.write(reply.subarray(0, 3))
						setTimeout(() => send(reply.subarray(3)), 2)
					} else send(reply)
				}
				while (buf.length) {
					if (buf[0] === 0xe0) {
						if (buf.length < 7) return
						assert(buf.subarray(0, 7).equals(BYE))
						buf = buf.subarray(7)
						stats.byes++
						sock.end()
						continue
					}
					if (buf.length < 11) return
					const n = buf.readUInt16BE(9)
					if (buf.length < 12 + n) return
					const b = buf.subarray(0, 12 + n)
					buf = buf.subarray(12 + n)
					assert.equal(b[2], 1)
					assert.equal(b[b.length - 1], 0xf7)
					const a = b.readUInt16BE(3),
						dst = b.readUInt16BE(5),
						op = b.readUInt16BE(7),
						p = b.subarray(11, -1)
					if (op === 4) {
						const name = p.subarray(0, -1).toString()
						let sid
						if (name === 'Editor Connection Manager') {
							assert.equal(dst, 0x0a5f)
							sid = 0x055c
						} else if (name === 'Patch Manager') {
							assert(managerReady)
							assert([1, 0x0a75].includes(dst))
							sid = 0x055b
						} else {
							assert(managerReady)
							assert.equal(dst, 1)
							assert(values.has(name), name)
							sid = 0x100 + ids.size
							ids.set(sid, name)
							stats.registrations++
						}
						send(frame(dst, 0, 2, word(sid)))
						continue
					}
					if (dst === 0x0a5f) {
						assert.equal(a, 0x055c)
						if (op === 0x0101) {
							assert.equal(n, 0)
							continue
						}
						assert.equal(op, 0x0100)
						assert.equal(p[p.length - 1], 0)
						managerReady = true
						send(frame(dst, a, 2))
						continue
					}
					if (op === 6) {
						assert(managerReady)
						assert.equal(dst, 1)
						assert.equal(n, 10)
						assert.equal(p.readUInt16BE(0), 0)
						assert.equal(p.readUInt16BE(2), a)
						const param = p.readUInt16BE(4)
						assert.equal(param, p.readUInt16BE(6))
						assert.equal(p.readUInt16BE(8), 1)
						const name = ids.get(a)
						assert(name)
						const key = name + ':' + param
						if (subs.has(key)) stats.duplicates++
						subs.add(key)
						stats.subscriptions++
						pairing.push({ a, param, name, key })
						continue
					}
					if (op === 8) {
						const v = pairing.shift()
						assert(v)
						assert.equal(a, v.a)
						assert.equal(dst, v.a)
						const raw = values.get(v.name).get(v.param)
						assert(raw, `${v.name} ${v.param}`)
						const ack = frame(a, a, 8)
						if (missing.has(v.key)) send(ack)
						else send(ack, frame(a, a, v.param, raw))
						continue
					}
					assert.equal(a, 0x055b)
					assert.equal(dst, 0x0a75)
					if (op === 9) {
						stats.patchDisconnects++
						continue
					}
					if (op === 0x0104) {
						const scene = p.readUInt16BE()
						stats.patchReads++
						const image = scenes.get(scene)
						if (!image) send(patchData(Buffer.alloc(320)))
						else {
							const blocks = image.scene.map((b) => Buffer.from(b))
							if (corruptVerify && stats.uploads.includes(scene)) blocks[0][0] ^= 1
							send(...blocks.map(patchData))
						}
						continue
					}
					if (op === 0x0115) {
						const scene = p.readUInt16BE()
						const image = scenes.get(scene)
						assert(image)
						send(patchData(Buffer.concat([word(scene), word(0), word(1240)])), patchData(image.filter))
						continue
					}
					if (op === 0x0105) {
						target = p.readUInt16BE()
						upload = []
						stats.uploads.push(target)
						continue
					}
					if (op === 0x0106) {
						assert(upload)
						upload.push(Buffer.from(p))
						if (dropUpload) {
							if (dropUpload === 'fin') sock.end()
							else sock.destroy()
							return
						}
						continue
					}
					if (op === 0x0114) {
						assert.equal(upload.length, 6)
						send(patchData(Buffer.alloc(0)))
						continue
					}
					if (op === 0x0116) {
						if (!filterHeader) {
							assert.equal(p.length, 6)
							assert.equal(p.readUInt16BE(0), target)
							assert.equal(p.readUInt16BE(4), 1240)
							filterHeader = true
						} else {
							assert.equal(p.length, 1240)
							scenes.set(target, { scene: upload, filter: Buffer.from(p) })
							upload = undefined
							filterHeader = false
							send(patchData(Buffer.alloc(0)))
						}
						continue
					}
					throw Error('unsupported opcode ' + op.toString(16))
				}
			} catch (e) {
				stats.errors.push(String(e))
				sock.destroy()
			}
		})
	})
	await new Promise((r) => server.listen(port, host, r))
	return {
		stats,
		host,
		port: server.address().port,
		values,
		scenes,
		emit(name, p, value) {
			values.get(name).set(p, Buffer.from(value))
			const id = [...peerIds].find(([, n]) => n === name)?.[0]
			if (id && peerSubs.has(name + ':' + p) && active && !active.destroyed) active.write(frame(id, id, p, value))
		},
		idleFin() {
			active?.end()
		},
		heartbeatEnabled(v) {
			replyHeart = v
		},
		breakUpload() {
			dropUpload = true
		},
		finUpload() {
			dropUpload = 'fin'
		},
		mismatch() {
			corruptVerify = true
		},
		malformed() {
			active?.write(Buffer.from('f00002000000000000000000', 'hex'))
		},
		async close() {
			active?.destroy()
			await Promise.all([new Promise((r) => server.close(r)), new Promise((r) => udp.close(r))])
			assert.deepEqual(stats.errors, [])
		},
	}
}
export const delay = sleep
