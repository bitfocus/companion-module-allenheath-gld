import net from 'node:net'
import dgram from 'node:dgram'
import { setTimeout as sleep } from 'node:timers/promises'
import { fullSnapshotReadAllowed } from './full-snapshot.js'
import { validateImage, type SceneImage } from './scene-backup.js'
import type { ObjectPlan } from './protected-read.js'
const HEART = Buffer.from('e0000103e7', 'hex'),
	BYE = Buffer.from('e00003425945e7', 'hex')
const REG = 1,
	MANAGER = 0x0a5f,
	PATCH = 0x0a75
const word = (n: number) => {
	const b = Buffer.alloc(2)
	b.writeUInt16BE(n)
	return b
}
const pack = (a: number, b: number, op: number, p: Buffer = Buffer.alloc(0)) =>
	Buffer.concat([Buffer.from('f00001', 'hex'), word(a), word(b), word(op), word(p.length), p, Buffer.from([0xf7])])
const key = (name: string, p: number) => name + ':' + p
const assert = (valid: () => boolean) => {
	if (!valid()) throw new Error('operation superseded')
}
class DataUnavailable extends Error {}
type FieldValue = { value: Buffer; at: number; revision: number; previous?: { value: Buffer; at: number } }
type Waiter = {
	match: (f: Buffer) => boolean
	resolve: (f: Buffer) => void
	reject: (e: Error) => void
	timer: ReturnType<typeof setTimeout>
}
export type PersistentHooks = {
	acquire: (signal: AbortSignal) => Promise<() => void>
	fault: (reason: string, idle: boolean) => void
	log: (m: string) => void
	closed: (clean: boolean) => void
	update: (name: string, p: number, value: Buffer, at: number, changed: boolean) => void
}
/** Capture-derived, single owner. TCP application frames and UDP heartbeat are independent.
 * All commands serialize; only initial subscription windows are pipelined (max eight).
 * No reconnect or fallback here. A lost heartbeat invalidates the entire subscription image. */
export class PersistentTransport {
	private tcp?: net.Socket
	private udp?: dgram.Socket
	private abort = new AbortController()
	private release?: () => void
	private opening?: Promise<void>
	private shutdown?: Promise<void>
	private heartbeat?: ReturnType<typeof setInterval>
	private lastHeart = 0
	private peerPort = 0
	private tag = 0
	private ready = false
	private stopped = false
	private failed?: Error
	private buf = Buffer.alloc(0)
	private waiters: Waiter[] = []
	private inbox: Buffer[] = []
	private hello?: Buffer
	private helloWake?: () => void
	private objects = new Map<string, number>()
	private names = new Map<number, string>()
	private subscribed = new Map<string, { name: string; parameter: number; width: number }>()
	private values = new Map<string, FieldValue>()
	private pendingValues = new Map<
		string,
		{ resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
	>()
	private tail: Promise<void> = Promise.resolve()
	private patchSid?: number
	private version = 0
	private pendingJobs = 0
	constructor(
		private host: string,
		private hooks: PersistentHooks,
		private port = 51321,
		private heartbeatMs = 1000,
		private timeout = 2500,
	) {}
	get healthy(): boolean {
		return (
			this.ready &&
			!this.stopped &&
			!this.failed &&
			Date.now() - this.lastHeart < Math.max(3500, this.heartbeatMs * 3.5)
		)
	}
	get active(): boolean {
		return !!this.opening && !this.stopped && !this.failed
	}
	get coverage(): number {
		return this.values.size
	}
	private log(m: string) {
		this.hooks.log('DEV189 ' + m)
	}
	private rejectAll(e: Error) {
		for (const w of this.waiters.splice(0)) {
			clearTimeout(w.timer)
			w.reject(e)
		}
		for (const w of this.pendingValues.values()) {
			clearTimeout(w.timer)
			w.reject(e)
		}
		this.pendingValues.clear()
		this.helloWake?.()
	}
	private fail(reason: string) {
		if (this.stopped || this.failed) return
		const idle = this.ready && this.pendingJobs === 0 && !this.waiters.length && !this.pendingValues.size
		this.failed = new Error(reason)
		this.ready = false
		this.log('SESSION FAULT ' + reason + ' idle=' + idle)
		try {
			this.hooks.fault(reason, idle)
		} catch (e) {
			this.log('fault persistence error ' + String(e))
		}
		this.rejectAll(this.failed)
		void this.close(false).catch((e) => this.log('close failed ' + String(e)))
	}
	private send(b: Buffer) {
		if (this.stopped || this.failed || !this.tcp?.writable) throw this.failed ?? new Error('AH-Net socket unavailable')
		if (this.ready && !this.healthy) throw new Error('AH-Net heartbeat stale')
		if (this.tcp.writableLength + b.length > 256 * 1024) throw new Error('AH-Net TX backlog exceeded')
		this.tcp.write(b)
	}
	private dispatch(f: Buffer) {
		if (this.tag && f[2] !== this.tag) throw new Error('unexpected AH-Net session tag')
		const a = f.readUInt16BE(3),
			b = f.readUInt16BE(5),
			op = f.readUInt16BE(7),
			n = f.readUInt16BE(9),
			name = this.names.get(a)
		// Subscribed value messages can arrive during ANY operation, including patch transfers.
		if (a === b && name) {
			const k = key(name, op),
				sub = this.subscribed.get(k)
			if (sub) {
				if (n !== sub.width) throw new Error('subscribed field width mismatch ' + k)
				const value = Buffer.from(f.subarray(11, -1)),
					old = this.values.get(k),
					at = Date.now(),
					changed = !!old && !old.value.equals(value)
				this.values.set(k, {
					value,
					at,
					revision: ++this.version,
					previous: old ? { value: old.value, at: old.at } : undefined,
				})
				const pending = this.pendingValues.get(k)
				if (pending) {
					this.pendingValues.delete(k)
					clearTimeout(pending.timer)
					pending.resolve()
				}
				try {
					this.hooks.update(name, op, value, at, changed)
				} catch (e) {
					this.log('local feedback callback failed ' + String(e))
				}
				return
			}
			if (op === 8 && n === 0) return
			if (n > 0 && fullSnapshotReadAllowed(name, op, n)) return
		}
		const i = this.waiters.findIndex((w) => w.match(f))
		if (i >= 0) {
			const w = this.waiters.splice(i, 1)[0]
			clearTimeout(w.timer)
			w.resolve(f)
			return
		}
		// Coalesced scene blocks may precede the next await. Only queue known patch data.
		if (this.patchSid !== undefined && a === PATCH && b === this.patchSid && op === 2) {
			if (this.inbox.length >= 16) throw new Error('patch response queue overflow')
			this.inbox.push(f)
			return
		}
		throw new Error('unexpected AH-Net frame ' + f.subarray(0, 11).toString('hex'))
	}
	private data(chunk: Buffer) {
		if (this.stopped) return
		try {
			this.buf = Buffer.concat([this.buf, chunk])
			if (this.buf.length > 512 * 1024) throw new Error('AH-Net receive buffer overflow')
			for (;;) {
				if (!this.hello) {
					if (this.buf.length < 8) return
					const b = this.buf.subarray(0, 8)
					if (!b.subarray(0, 5).equals(Buffer.from('e000040203', 'hex')) || b[7] !== 0xe7 || !b.readUInt16BE(5))
						throw new Error('invalid negotiated UDP handshake')
					this.hello = Buffer.from(b)
					this.buf = this.buf.subarray(8)
					this.helloWake?.()
					continue
				}
				if (this.buf.length < 11) return
				if (this.buf[0] !== 0xf0 || this.buf[1] !== 0 || !this.buf[2]) throw new Error('invalid AH-Net frame header')
				const n = this.buf.readUInt16BE(9)
				if (n > 15000) throw new Error('AH-Net frame too large')
				if (this.buf.length < n + 12) return
				const f = this.buf.subarray(0, n + 12)
				this.buf = this.buf.subarray(n + 12)
				if (f[f.length - 1] !== 0xf7) throw new Error('invalid AH-Net terminator')
				this.dispatch(f)
			}
		} catch (e) {
			this.fail(String(e))
		}
	}
	private async wait(match: (f: Buffer) => boolean): Promise<Buffer> {
		if (this.failed || this.stopped) return Promise.reject(this.failed ?? new Error('transport closed'))
		const i = this.inbox.findIndex(match)
		if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0])
		return new Promise((resolve, reject) => {
			const w: Waiter = {
				match,
				resolve,
				reject,
				timer: setTimeout(() => {
					const i = this.waiters.indexOf(w)
					if (i >= 0) this.waiters.splice(i, 1)
					reject(new Error('AH-Net response timeout'))
				}, this.timeout),
			}
			this.waiters.push(w)
		})
	}
	private async exchange(b: Buffer, match: (f: Buffer) => boolean) {
		const waiting = this.wait(match)
		try {
			this.send(b)
		} catch (e) {
			this.fail(String(e))
		}
		return waiting
	}
	private async register(name: string, target = REG) {
		const f = await this.exchange(
			pack(0, target, 4, Buffer.from(name + '\0', 'ascii')),
			(f) =>
				f.length === 14 &&
				f.readUInt16BE(3) === target &&
				f.readUInt16BE(5) === 0 &&
				f.readUInt16BE(7) === 2 &&
				f.readUInt16BE(9) === 2,
		)
		if (!this.tag) this.tag = f[2]
		if (f[2] !== this.tag) throw new Error('registration tag mismatch')
		const sid = f.readUInt16BE(11)
		if (!sid) throw new Error('zero registration ID')
		return sid
	}
	private async open() {
		this.release = await this.hooks.acquire(this.abort.signal)
		if (this.stopped) {
			this.release()
			this.release = undefined
			throw new Error('transport closed')
		}
		const tcp = (this.tcp = new net.Socket())
		tcp.on('data', (b: Buffer) => this.data(b))
		tcp.on('error', (e) => this.fail('TCP ' + e.message))
		tcp.on('end', () => this.fail('unexpected TCP FIN'))
		tcp.on('close', () => this.fail('unexpected TCP close'))
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				tcp.destroy()
				reject(new Error('TCP connect timeout'))
			}, this.timeout)
			tcp.once('connect', () => {
				clearTimeout(timer)
				resolve()
			})
			tcp.once('error', (e) => {
				clearTimeout(timer)
				reject(e)
			})
			tcp.once('close', () => {
				clearTimeout(timer)
				reject(new Error('TCP closed during connect'))
			})
			tcp.connect(this.port, this.host)
		})
		tcp.setNoDelay(true)
		tcp.setKeepAlive(true, 10000)
		const address = tcp.localAddress,
			remote = tcp.remoteAddress
		if (!address || !remote || tcp.remoteFamily !== 'IPv4') throw new Error('IPv4 AH-Net connection required')
		const udp = (this.udp = dgram.createSocket('udp4'))
		udp.on('error', (e) => this.fail('UDP ' + e.message))
		udp.on('message', (b, r) => {
			if (r.address === remote && r.port === this.peerPort && b.equals(HEART)) this.lastHeart = Date.now()
		})
		await new Promise<void>((resolve, reject) => {
			udp.once('error', reject)
			udp.bind(0, address, () => {
				udp.off('error', reject)
				resolve()
			})
		})
		const localPort = udp.address().port
		this.send(Buffer.concat([Buffer.from('e000040103', 'hex'), word(localPort), Buffer.from([0xe7])]))
		const deadline = Date.now() + this.timeout
		while (!this.hello && !this.failed && !this.stopped && Date.now() < deadline)
			await new Promise<void>((r) => {
				const t = setTimeout(r, Math.max(1, deadline - Date.now()))
				this.helloWake = () => {
					clearTimeout(t)
					r()
				}
			})
		this.helloWake = undefined
		if (!this.hello || this.failed || this.stopped) throw this.failed ?? new Error('AH-Net hello timeout')
		this.peerPort = this.hello.readUInt16BE(5)
		// A real UDP socket, bound to the same local interface, advertised in the hello.
		// Exact five-byte heartbeat from the capture; no discovery/meter subscriptions.
		const tick = () => {
			if (this.stopped) return
			if (this.lastHeart && Date.now() - this.lastHeart > Math.max(3500, this.heartbeatMs * 3.5)) {
				this.fail('UDP heartbeat expired')
				return
			}
			try {
				udp.send(HEART, this.peerPort, remote, (e) => {
					if (e) this.fail('UDP send ' + e.message)
				})
			} catch (e) {
				this.fail(String(e))
			}
		}
		tick()
		this.heartbeat = setInterval(tick, this.heartbeatMs)
		this.heartbeat.unref?.()
		const id = await this.register('Editor Connection Manager', MANAGER)
		const response = this.wait(
			(f) =>
				f.readUInt16BE(3) === MANAGER && f.readUInt16BE(5) === id && f.readUInt16BE(7) === 2 && f.readUInt16BE(9) === 0,
		)
		try {
			this.send(pack(id, MANAGER, 0x0101))
			this.send(pack(id, MANAGER, 0x0100, Buffer.from('Companion GLD\0', 'ascii')))
		} catch (e) {
			this.fail(String(e))
		}
		await response
		const hbDeadline = Date.now() + Math.max(this.timeout, 3500)
		while (!this.lastHeart && !this.failed && !this.stopped && Date.now() < hbDeadline) await sleep(20)
		if (!this.lastHeart || this.failed || this.stopped)
			throw this.failed ?? new Error('no negotiated UDP heartbeat reply')
		if (this.stopped || this.failed) throw this.failed ?? new Error('transport closed')
		this.ready = true
		this.log(
			`PERSISTENT READY local=${address}:${localPort} remote=${remote}:${this.peerPort} TCP=${this.port} tag=${this.tag}; heartbeat confirmed`,
		)
	}
	private async ensure() {
		if (this.stopped || this.failed) throw this.failed ?? new Error('transport closed')
		if (!this.opening)
			this.opening = this.open().catch((e) => {
				if (!this.stopped) this.fail(String(e))
				throw e
			})
		await this.opening
		if (!this.healthy) throw new Error('AH-Net heartbeat unavailable')
	}
	private async run<T>(valid: () => boolean, job: () => Promise<T>): Promise<T> {
		this.pendingJobs++
		const p = this.tail
			.then(async () => {
				assert(valid)
				await this.ensure()
				assert(valid)
				try {
					return await job()
				} catch (e) {
					if (!this.stopped && !(e instanceof DataUnavailable) && valid()) this.fail(String(e))
					throw e
				}
			})
			.finally(() => {
				this.pendingJobs--
			})
		this.tail = p.then(
			() => {},
			() => {},
		)
		return p
	}
	private async object(name: string) {
		let sid = this.objects.get(name)
		if (sid !== undefined) return sid
		sid = await this.register(name)
		if (this.names.has(sid)) throw new Error('duplicate mixer registration ID')
		this.objects.set(name, sid)
		this.names.set(sid, name)
		return sid
	}
	private async subscribe(name: string, fields: readonly { parameter: number; width: number }[], valid: () => boolean) {
		assert(valid)
		const sid = await this.object(name)
		const todo = fields.filter((f) => !this.subscribed.has(key(name, f.parameter)))
		for (let i = 0; i < todo.length; i += 8) {
			assert(valid)
			const group = todo.slice(i, i + 8)
			const frames: Buffer[] = []
			const promises: Promise<void>[] = []
			for (const f of group) {
				const k = key(name, f.parameter)
				if (this.subscribed.has(k)) continue
				this.subscribed.set(k, { name, ...f })
				promises.push(
					new Promise<void>((resolve, reject) => {
						const timer = setTimeout(() => {
							this.pendingValues.delete(k)
							this.log('VALUE NOT AVAILABLE ' + k + '; no retry')
							resolve()
						}, this.timeout)
						this.pendingValues.set(k, { resolve, reject, timer })
					}),
				)
				frames.push(
					pack(sid, REG, 6, Buffer.concat([word(0), word(sid), word(f.parameter), word(f.parameter), word(1)])),
					pack(sid, sid, 8),
				)
			}
			if (frames.length) {
				try {
					this.send(Buffer.concat(frames))
				} catch (e) {
					this.fail(String(e))
				}
				await Promise.all(promises)
				await sleep(12)
			}
		}
	}
	async readMany(
		objects: readonly ObjectPlan[],
		valid: () => boolean,
		progress: (done: number, total: number) => void,
		onField?: (name: string, p: number, value: Buffer, at: number) => void,
		requireSecond = false,
	): Promise<{ values: Map<string, Map<number, Buffer<ArrayBufferLike>>> }> {
		// Validate entire plan BEFORE traffic. Duplicate names/parameters are prohibited.
		const names = new Set<string>()
		let total = 0
		for (const o of objects) {
			if (
				names.has(o.name) ||
				!o.fields.length ||
				new Set(o.fields.map((f) => f.parameter)).size !== o.fields.length ||
				o.fields.some((f) => !fullSnapshotReadAllowed(o.name, f.parameter, f.width))
			)
				return Promise.reject(new Error('unapproved persistent read plan ' + o.name))
			names.add(o.name)
			total += o.fields.length
		}
		if (total < 1 || total > 4000) return Promise.reject(new Error('invalid persistent plan size'))
		return this.run(valid, async () => {
			let done = 0
			for (const o of objects) {
				assert(valid)
				await this.subscribe(o.name, o.fields, valid)
				done += o.fields.length
				progress(done, total)
			}
			assert(valid)
			if (!this.healthy) throw new Error('AH-Net heartbeat stale at snapshot')
			// Snapshot from the live subscription image at one JS turn, not a mix of early and late reads.
			const values = new Map<string, Map<number, Buffer>>()
			for (const o of objects) {
				const m = new Map<number, Buffer>()
				values.set(o.name, m)
				for (const f of o.fields) {
					const v = this.values.get(key(o.name, f.parameter))
					if (!v || v.value.length !== f.width) continue
					if (
						requireSecond &&
						(!v.previous ||
							v.previous.at === v.at ||
							!(
								v.previous.value.equals(v.value) ||
								(v.value.length === 2 &&
									v.previous.value.length === 2 &&
									v.value.readUInt16BE() <= 0x26aa &&
									v.previous.value.readUInt16BE() <= 0x26aa)
							))
					)
						continue
					m.set(f.parameter, Buffer.from(requireSecond ? v.previous!.value : v.value))
					onField?.(o.name, f.parameter, Buffer.from(v.value), v.at)
				}
			}
			return { values }
		})
	}
	// For command confirmation, never treat a pre-command cached value as a fresh observation.
	observation(name: string, p: number): { value: Buffer<ArrayBuffer>; at: number } | undefined {
		const v = this.values.get(key(name, p))
		return v ? { value: Buffer.from(v.value), at: v.at } : undefined
	}
	private async patch() {
		if (this.patchSid !== undefined) return this.patchSid
		const a = await this.register('Patch Manager', PATCH),
			b = await this.register('Patch Manager', REG)
		if (a !== b || this.names.has(a)) throw new Error('Patch registration mismatch')
		this.patchSid = a
		return a
	}
	async scene(
		scene: number,
		valid: () => boolean,
		prepare?: (original: SceneImage | null) => SceneImage | undefined,
	): Promise<SceneImage | null> {
		if (!Number.isInteger(scene) || scene < 1 || scene > 500)
			return Promise.reject(new Error('invalid saved scene number'))
		return this.run(valid, async () => {
			let inTransfer = false
			try {
				const sid = await this.patch()
				const match = (f: Buffer) => f.readUInt16BE(3) === PATCH && f.readUInt16BE(5) === sid && f.readUInt16BE(7) === 2
				const send = (op: number, p: Buffer = Buffer.alloc(0)) => {
					assert(valid)
					this.send(pack(sid, PATCH, op, p))
				}
				const data = async () => Buffer.from((await this.wait(match)).subarray(11, -1))
				inTransfer = true
				send(0x0104, word(scene))
				const first = await data()
				if (first.length !== 320) throw new Error('invalid scene header')
				let result: SceneImage | null = null
				if (!first.every((b) => b === 0)) {
					const chunks = [first]
					for (let i = 1; i < 6; i++) {
						const b = await data()
						if (i < 5 ? b.length !== 15000 : b.length < 1 || b.length >= 15000) throw new Error('invalid scene chunk')
						chunks.push(b)
					}
					send(0x0115, word(scene))
					const h = await data()
					if (h.length !== 6 || h.readUInt16BE(0) !== scene || h.readUInt16BE(4) !== 1240)
						throw new Error('invalid scene filter header')
					const filter = await data()
					result = { scene: chunks, filter }
					validateImage(result)
				}
				inTransfer = false
				if (prepare) {
					assert(valid)
					let image: SceneImage | undefined
					try {
						image = prepare(result)
						if (image) validateImage(image)
					} catch (e) {
						throw new DataUnavailable(String(e))
					}
					if (image) {
						inTransfer = true
						send(0x0105, word(scene))
						for (const chunk of image.scene) send(0x0106, chunk)
						send(0x0114)
						if ((await data()).length !== 0) throw new Error('scene upload acknowledgement mismatch')
						send(0x0116, Buffer.concat([word(scene), word(0), word(image.filter.length)]))
						send(0x0116, image.filter)
						if ((await data()).length !== 0) throw new Error('scene filter acknowledgement mismatch')
						this.log('UPLOAD ACKNOWLEDGED scene=' + scene + '; fresh readback required')
						inTransfer = false
					}
				}
				return result
			} catch (e) {
				if (inTransfer && !this.stopped) this.fail('interrupted patch transfer: ' + String(e))
				throw e
			}
		})
	}
	async close(clean = true): Promise<void> {
		if (this.shutdown) return this.shutdown
		this.stopped = true
		this.ready = false
		this.abort.abort()
		this.rejectAll(new Error('persistent session closed'))
		if (this.heartbeat) clearInterval(this.heartbeat)
		this.shutdown = (async () => {
			const s = this.tcp
			let graceful = clean && !this.failed && !!this.hello && !!s?.writable
			const canBye = !!this.hello && !!s?.writable
			if (s && !s.closed) {
				await new Promise<void>((resolve) => {
					const t = setTimeout(() => {
						graceful = false
						s.destroy()
					}, 1500)
					s.once('close', () => {
						clearTimeout(t)
						resolve()
					})
					if (s.destroyed) {
						graceful = false
						return
					}
					if (canBye) {
						try {
							const frames = graceful && this.patchSid !== undefined ? [pack(this.patchSid, PATCH, 9), BYE] : [BYE]
							s.end(Buffer.concat(frames))
						} catch {
							graceful = false
							s.destroy()
						}
					} else s.destroy()
				})
			}
			try {
				this.udp?.close()
			} catch {
				/* Best-effort cleanup; preserve the original outcome. */
			}
			this.values.clear()
			this.subscribed.clear()
			this.inbox = []
			try {
				this.hooks.closed(graceful)
			} finally {
				this.release?.()
				this.release = undefined
			}
			this.log('PERSISTENT CLOSED graceful=' + graceful)
		})()
		return this.shutdown
	}
}
