import { legacyAhnetDisabled } from './protected-read.js'
import { type BeforeSceneWrite, type SceneImage, validateImage } from './scene-backup.js'
/**
 * Patch Manager scene transport, reconstructed from three complete
 * GLD Editor captures. No recorded scene snapshots are bundled.
 *
 * AH-Net frames have a 2-byte payload length at offsets 9..10. The payload
 * is binary, and can contain F0/F7: NEVER frame by scanning for MIDI F7.
 *
 * Copy is a live READ of the source scene (01 04/01 15), followed by the
 * captured WRITE sequence (01 05/01 06/01 14/01 16), and a readback check.
 * Store is deliberately NOT mapped to scene copy: the captured Editor store
 * uploaded the Editor's *current live-mix cache*, which is not a stored scene.
 */
import net from 'node:net'
import { parseSceneRecords, serializeSceneRecords, inputSceneLayout, type SceneRecord } from './scene-records.js'
import { randomBytes, createHash } from 'node:crypto'

const PORT = 51321
const REMOTE_PATCH_MANAGER = Buffer.from([0x0a, 0x75]) // observed in all 3 captures; discovery still unverified after reboot
const MAX_FRAME_BYTES = 15012
const MAX_WAIT_MS = 7000

function u16(value: number): Buffer {
	if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`Invalid UInt16: ${value}`)
	const buf = Buffer.alloc(2)
	buf.writeUInt16BE(value)
	return buf
}
function validScene(value: number): boolean {
	return Number.isInteger(value) && value >= 1 && value <= 500
}
function sha(value: Buffer): string {
	return createHash('sha256').update(value).digest('hex').slice(0, 12)
}
function bytesFromFrame(frame: Buffer): Buffer {
	return frame.subarray(11, frame.length - 1)
}
function isData(frame: Buffer, sid: Buffer): boolean {
	return (
		frame.subarray(3, 5).equals(REMOTE_PATCH_MANAGER) &&
		frame.subarray(5, 7).equals(sid) &&
		frame[7] === 0 &&
		frame[8] === 2
	)
}
function decodeFrame(buf: Buffer): string {
	return `${buf.subarray(3, 5).toString('hex')}->${buf.subarray(5, 7).toString('hex')}, op=${buf.subarray(7, 9).toString('hex')}, data=${buf.readUInt16BE(9)}`
}

export class BlankSceneError extends Error {
	constructor(public readonly scene: number) {
		super(`Scene ${scene}: blank (zero metadata header)`)
	}
}

class PatchLink {
	private socket = legacyAhnetDisabled() as net.Socket
	private incoming = Buffer.alloc(0)
	private notify?: () => void
	private fault?: Error
	readonly log: (message: string) => void
	readonly host: string
	sid?: Buffer
	private diagnosticTrace = false
	private recvEvents = 0
	private lastReceiveAt?: number
	private sceneDataFrames = 0

	/** DEV112: local TCP receive telemetry only; does not alter AH-Net messages. */
	enableTransportTrace(): void {
		this.diagnosticTrace = true
	}
	transportState(): string {
		const first = this.incoming.subarray(0, 24).toString('hex') || '(empty)'
		const length = this.incoming.length
		const start = this.incoming.indexOf(Buffer.from([0xf0, 0x00]))
		let status: string
		if (length === 0) status = 'NO_PENDING_BYTES (no subsequent TCP data, or all frames consumed)'
		else if (start < 0) status = `NO_AHNET_HEADER offset=-1`
		else if (length - start < 11) status = `PARTIAL_FRAME_HEADER start=${start} needHeader=${11 - (length - start)}`
		else {
			const expected = this.incoming.readUInt16BE(start + 9) + 12
			status =
				length - start < expected
					? `PARTIAL_FRAME start=${start} declaredBytes=${expected} receivedFromStart=${length - start} missingBytes=${expected - (length - start)}`
					: `COMPLETE_UNCONSUMED_FRAME start=${start} declaredBytes=${expected}`
		}
		return `tcpRxTotal=${this.socket.bytesRead} tcpTxTotal=${this.socket.bytesWritten} recvEvents=${this.recvEvents} readSceneDataFrames=${this.sceneDataFrames} buffered=${length} lastRxMsAgo=${this.lastReceiveAt ? Date.now() - this.lastReceiveAt : 'NEVER'} connected=${!this.socket.destroyed} local=${this.socket.localAddress ?? '?'}:${this.socket.localPort ?? '?'} remote=${this.socket.remoteAddress ?? '?'}:${this.socket.remotePort ?? '?'} rxPrefix=${first} bufferStatus=${status}`
	}

	constructor(host: string, log: (message: string) => void) {
		this.host = host
		this.log = log
		this.socket.on('data', (chunk: Buffer) => {
			this.incoming = Buffer.concat([this.incoming, chunk])
			this.recvEvents++
			this.lastReceiveAt = Date.now()
			if (this.diagnosticTrace && this.recvEvents <= 24)
				this.log(
					`DEV113 TCP RECEIVED event=${this.recvEvents} chunkBytes=${chunk.length} queuedBytes=${this.incoming.length} first24=${chunk.subarray(0, 24).toString('hex')}`,
				)
			if (this.incoming.length > 2_000_000) {
				this.fault = new Error('AH-Net receive buffer exceeded limit')
				this.socket.destroy()
			}
			this.notify?.()
		})
		this.socket.on('error', (e) => {
			this.fault = e
			this.notify?.()
		})
		this.socket.on('close', () => {
			this.fault ??= new Error('AH-Net Patch Manager disconnected')
			this.notify?.()
		})
	}
	async waitForBytes(size: number, ms = MAX_WAIT_MS): Promise<Buffer> {
		const deadline = Date.now() + ms
		while (this.incoming.length < size) {
			if (this.fault) throw this.fault
			const remaining = deadline - Date.now()
			if (remaining <= 0) throw new Error(`AH-Net timeout waiting for ${size} bytes, got ${this.incoming.length}`)
			await this.changed(remaining)
		}
		const part = this.incoming.subarray(0, size)
		this.incoming = this.incoming.subarray(size)
		return part
	}
	private async changed(ms: number): Promise<void> {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				this.notify = undefined
				resolve()
			}, ms)
			this.notify = () => {
				clearTimeout(timer)
				this.notify = undefined
				resolve()
			}
		})
	}
	async nextFrame(ms = MAX_WAIT_MS): Promise<Buffer> {
		const deadline = Date.now() + ms
		while (true) {
			if (this.fault) throw this.fault
			// Registration and AH-Net scene messages share this header. The payload
			// is length-coded; scanning for F7 would corrupt the ~15 KB data chunks.
			const start = this.incoming.indexOf(Buffer.from([0xf0, 0x00]))
			if (start < 0) {
				if (this.incoming.length > 2) this.incoming = this.incoming.subarray(this.incoming.length - 2)
			} else if (start > 0) {
				this.incoming = this.incoming.subarray(start)
			} else if (this.incoming.length >= 3 && this.incoming[2] === 0) {
				// Session tag 0 is reserved; retain synchronization without treating it as valid AH-Net.
				this.incoming = this.incoming.subarray(1)
			} else if (this.incoming.length >= 11) {
				const declared = this.incoming.readUInt16BE(9)
				const total = 12 + declared
				if (total > MAX_FRAME_BYTES) throw new Error(`Impossible AH-Net frame size ${total}`)
				if (this.incoming.length >= total) {
					if (this.incoming[total - 1] !== 0xf7) throw new Error(`Bad AH-Net frame terminator (${total} bytes)`)
					const frame = this.incoming.subarray(0, total)
					this.incoming = this.incoming.subarray(total)
					if (this.diagnosticTrace)
						this.log(
							`DEV113 TCP FRAME tag=0x${frame[2].toString(16).padStart(2, '0')} opcode=${frame.subarray(7, 9).toString('hex')} declaredPayload=${declared} frameBytes=${total} bufferedAfter=${this.incoming.length}`,
						)
					return frame
				}
			}
			const remaining = deadline - Date.now()
			if (remaining <= 0) throw new Error('Timed out waiting for AH-Net frame')
			await this.changed(remaining)
		}
	}
	async writeRaw(payload: Buffer): Promise<void> {
		if (this.fault) throw this.fault
		await new Promise<void>((resolve, reject) =>
			this.socket.write(payload, (error) => (error ? reject(error) : resolve())),
		)
	}
	async open(): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error('AH-Net TCP connect timed out')), 4000)
			this.socket.connect(PORT, this.host, () => {
				clearTimeout(timeout)
				resolve()
			})
			this.socket.once('error', (error) => {
				clearTimeout(timeout)
				reject(error)
			})
		})
		// Captured GLD Editor transport handshake.
		await this.writeRaw(Buffer.concat([Buffer.from('e000040103', 'hex'), randomBytes(2), Buffer.from([0xe7])]))
		const hello = await this.waitForBytes(8, 3000)
		if (!hello.subarray(0, 5).equals(Buffer.from('e000040203', 'hex')) || hello[7] !== 0xe7) {
			throw new Error(`GLD rejected AH-Net handshake: ${hello.toString('hex')}`)
		}
		const name = Buffer.from('Patch Manager\0', 'ascii')
		// GLD Editor registers its Patch Manager twice at startup: once against
		// the console Patch Manager object (0A75), once against AH-Net registry
		// (0001). Both captured replies assigned the same client object ID 055B.
		// DEV86 mistakenly registered only Mix Mixer and reused that object's ID.
		const reg = (target: Buffer) =>
			Buffer.concat([
				Buffer.from([0xf0, 0, 1, 0, 0]),
				target,
				Buffer.from([0, 4]),
				u16(name.length),
				name,
				Buffer.from([0xf7]),
			])
		await this.writeRaw(reg(REMOTE_PATCH_MANAGER))
		await this.writeRaw(reg(Buffer.from([0, 1])))
		let directReply: Buffer | undefined
		let registryReply: Buffer | undefined
		for (let attempt = 0; attempt < 24; attempt++) {
			const frame = await this.nextFrame(3000)
			if (frame.length === 14 && frame.subarray(5, 11).equals(Buffer.from('000000020002', 'hex'))) {
				const target = frame.subarray(3, 5)
				if (target.equals(REMOTE_PATCH_MANAGER)) directReply = Buffer.from(frame.subarray(11, 13))
				if (target.equals(Buffer.from([0, 1]))) registryReply = Buffer.from(frame.subarray(11, 13))
			} else {
				this.log(`Patch Manager startup frame: ${decodeFrame(frame)}`)
			}
			if (directReply && registryReply) {
				if (!directReply.equals(registryReply))
					throw new Error('Patch Manager registration returned inconsistent client IDs')
				this.sid = registryReply
				this.log(
					`Patch Manager dual registration confirmed: mixer assigned ${this.sid.toString('hex')}; receive session tag=0x${frame[2].toString(16).padStart(2, '0')} (dynamic per connection)`,
				)
				return
			}
		}
		throw new Error(
			`Incomplete Patch Manager dual registration: direct=${directReply?.toString('hex') ?? '-'} registry=${registryReply?.toString('hex') ?? '-'}`,
		)
	}
	makeFrame(destination: Buffer, opcode: number, data: Buffer): Buffer {
		if (!this.sid) throw new Error('Patch Manager not registered')
		if (data.length > 15000) throw new Error('AH-Net payload too large')
		return Buffer.concat([
			Buffer.from([0xf0, 0, 1]),
			this.sid,
			destination,
			u16(opcode),
			u16(data.length),
			data,
			Buffer.from([0xf7]),
		])
	}
	async send(opcode: number, data: Buffer, destination = REMOTE_PATCH_MANAGER): Promise<void> {
		await this.writeRaw(this.makeFrame(destination, opcode, data))
	}
	async getDataFrame(timeout = MAX_WAIT_MS): Promise<Buffer> {
		if (!this.sid) throw new Error('Unregistered Patch Manager')
		for (let i = 0; i < 35; i++) {
			const frame = await this.nextFrame(timeout)
			if (isData(frame, this.sid)) {
				this.sceneDataFrames++
				this.log(`PATCH READ RESPONSE: ${decodeFrame(frame)}`)
				return frame
			}
			if (frame[7] === 0 && frame[8] === 0x0d) throw new Error(`Mixer refused scene request: ${decodeFrame(frame)}`)
			this.log(`Ignored non-scene reply ${decodeFrame(frame)}`)
		}
		throw new Error('GLD scene read returned only unrelated responses')
	}
	async readScene(scene: number, progress?: (chunks: number) => void): Promise<Buffer[]> {
		if (scene < 0 || scene > 500) throw new Error('Invalid scene number')
		// Firmware v1.63: Patch Manager dispatches 0x0104 to PatchDownload.
		// Scene number 0 selects GetObjectStatus/current-settings gathering;
		// numbered scenes load a patch from flash. Zero is READ ONLY.
		if (scene === 0) this.log('DEV106 LIVE REQUEST: AH-Net 0x0104 + 0x0000 (firmware current-settings branch)')
		await this.send(0x0104, u16(scene))
		this.log(
			`PATCH READ REQUEST SENT: scene=${scene} opcode=0x0104 client=${this.sid?.toString('hex') ?? '?'}; awaiting first data frame`,
		)
		const received: Buffer[] = []
		for (let i = 0; i < 6; i++) {
			// A full live mixer walk may take more time than a flash-scene read.
			const frame = await this.getDataFrame(scene === 0 ? 20000 : MAX_WAIT_MS)
			const payload = bytesFromFrame(frame)
			if (
				(i === 0 && payload.length !== 320) ||
				(i >= 1 && i <= 4 && payload.length !== 15000) ||
				(i === 5 && (payload.length < 1 || payload.length >= 15000))
			) {
				throw new Error(`Scene ${scene}: unexpected data chunk ${i + 1} size ${payload.length}`)
			}
			if (i === 0 && scene > 0 && payload.every((b) => b === 0)) throw new BlankSceneError(scene)
			received.push(Buffer.from(payload))
			progress?.(received.length)
			if (i === 0) {
				const nonZero = payload.reduce((n, b) => n + (b !== 0 ? 1 : 0), 0)
				const name = payload
					.subarray(0, 32)
					.toString('latin1')
					// eslint-disable-next-line no-control-regex -- Reject or sanitize control bytes from mixer data and labels.
					.replace(/[\x00-\x1f\x7f-\xff]/g, '.')
					.trim()
				this.log(
					`DEV113 SCENE ${scene} HEADER: metadataBytes=${payload.length} nonZero=${nonZero}/320 initialText=${JSON.stringify(name)} headerHash=${sha(payload)}. First 320 bytes alone do NOT prove a complete scene exists.`,
				)
			}
		}
		this.log(
			`Read Scene ${scene}: ${received.map((b) => b.length).join('+')} bytes; content ${sha(Buffer.concat(received.slice(1)))}`,
		)
		return received
	}
	/** DEV108: fully observe the firmware's Scene 0 read pathway.
	 * A zero-length 0x0002 reply is NOT sufficient proof of completion.
	 * DEV107 erroneously stopped after the first two-second idle interval,
	 * despite describing a ten-second observation window. This diagnostic
	 * keeps listening for the full bounded interval without sending writes.
	 */
	async inspectLiveResponse(
		logPrefix: string = 'DEV108',
	): Promise<{ hash?: string; bytes: number; chunks: number[]; frames: number; emptyFrames: number }> {
		if (!this.sid) throw new Error('Patch Manager not registered')
		this.log(`${logPrefix} LIVE REQUEST: READ ONLY 0x0104/0x0000`)
		await this.send(0x0104, u16(0))
		const chunks: Buffer[] = []
		let frames = 0
		let emptyFrames = 0
		let relevantFrames = 0
		let idleWindows = 0
		const start = Date.now()
		const firstFrameDeadline = start + 20000
		let lastFrameAt: number | undefined
		let lastError = ''
		// For Scene 0, a response may be asynchronous. Never stop just because
		// ONE 2-second read returned no bytes; DEV107 did that incorrectly.
		while (frames < 32) {
			const deadline = lastFrameAt === undefined ? firstFrameDeadline : lastFrameAt + 10000
			const remaining = deadline - Date.now()
			if (remaining <= 0) break
			let frame: Buffer
			try {
				frame = await this.nextFrame(Math.min(2000, remaining))
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				if (message === 'Timed out waiting for AH-Net frame') {
					idleWindows++
					continue
				}
				lastError = message
				this.log(`${logPrefix} READ ERROR: ${message}`)
				break
			}
			const sinceStart = Date.now() - start
			lastFrameAt = Date.now()
			frames++
			const payload = bytesFromFrame(frame)
			const relevant = isData(frame, this.sid)
			const from = frame.subarray(3, 5).toString('hex')
			const to = frame.subarray(5, 7).toString('hex')
			const opcode = frame.subarray(7, 9).toString('hex')
			this.log(
				`${logPrefix} FRAME ${frames}: t=${sinceStart}ms from=${from} to=${to} op=0x${opcode} len=${payload.length} sceneData=${relevant ? 'yes' : 'no'} hexPrefix=${payload.subarray(0, 24).toString('hex') || '(empty)'}`,
			)
			if (relevant) {
				relevantFrames++
				if (payload.length === 0) emptyFrames++
				else chunks.push(Buffer.from(payload))
			}
			// Continue observing for full timeout even after six normal chunks,
			// so the diagnostic doesn't conceal an unexpected additional frame.
		}
		const lengths = chunks.map((chunk) => chunk.length)
		const expected =
			chunks.length === 6 &&
			chunks[0].length === 320 &&
			chunks.slice(1, 5).every((c) => c.length === 15000) &&
			chunks[5].length > 0 &&
			chunks[5].length < 15000
		const bytes = expected
			? chunks.slice(1).reduce((total, chunk) => total + chunk.length, 0)
			: chunks.reduce((total, chunk) => total + chunk.length, 0)
		this.log(
			`${logPrefix} RESPONSE SUMMARY: totalFrames=${frames} sceneDataFrames=${relevantFrames} emptySceneDataFrames=${emptyFrames} nonemptySceneChunks=${lengths.join('+') || '(none)'} bytes=${bytes} expectedSixChunkLayout=${expected ? 'YES' : 'NO'} idleIntervals=${idleWindows} totalMs=${Date.now() - start} lastError=${lastError || '(none)'}`,
		)
		if (!expected)
			this.log(
				`${logPrefix} LIVE STATE UNAVAILABLE: no complete verified live payload; Store remains disabled; NO writes`,
			)
		else
			this.log(
				`${logPrefix} LIVE CANDIDATE: must compare physical changes and verify stored data before enabling Store`,
			)
		return {
			hash: expected ? sha(Buffer.concat(chunks.slice(1))) : undefined,
			bytes,
			chunks: lengths,
			frames,
			emptyFrames,
		}
	}
	/** DEV109 only. The three registry event declarations below were observed
	 * during GLD Editor 1.51 Patch Manager startup in the user-provided PCAP.
	 * These are registry declarations, NOT mixer scene writes. We intentionally
	 * do not modify the established Copy Scene transport's startup sequence.
	 */
	async announceEditorPatchEvents(): Promise<void> {
		if (!this.sid) throw new Error('Cannot declare events before AH-Net registration')
		const registry = Buffer.from([0, 1])
		for (const opcode of [0x1004, 0x1005, 0x1006]) {
			const payload = Buffer.concat([u16(0), this.sid, u16(opcode), u16(opcode), u16(0)])
			await this.send(0x0006, payload, registry)
			this.log(
				`DEV109 REGISTRY ANNOUNCE: event=0x${opcode.toString(16)} payload=${payload.toString('hex')} (captured Editor initialization, NOT scene write)`,
			)
		}
	}

	async readFilter(scene: number): Promise<Buffer> {
		await this.send(0x0115, u16(scene))
		const first = bytesFromFrame(await this.getDataFrame())
		if (first.length !== 6 || first.readUInt16BE(0) !== scene) throw new Error(`Scene ${scene}: filter header mismatch`)
		const expected = first.readUInt16BE(4)
		if (expected < 1 || expected > 15000) throw new Error(`Scene ${scene}: invalid filter size ${expected}`)
		const data = bytesFromFrame(await this.getDataFrame())
		if (data.length !== expected)
			throw new Error(`Scene ${scene}: filter expected ${expected} bytes, got ${data.length}`)
		this.log(`Read Scene ${scene} filter: ${expected} bytes`)
		return Buffer.from(data)
	}
	async writeScene(
		destination: number,
		scene: Buffer[],
		filter: Buffer,
		preserveMetadata = false,
		progress?: (frames: number) => void,
	): Promise<void> {
		if (!validScene(destination)) throw new Error('Destination must be Scene 1–500')
		if (scene.length !== 6 || scene[0].length !== 320 || filter.length < 1 || filter.length > 15000) {
			throw new Error('Invalid source scene data; refusing write')
		}
		// In the captured Copy, GLD Editor keeps the target's scene label rather
		// than copying source label, while preserving all other metadata bytes.
		const metadata = Buffer.from(scene[0])
		// The first 14 bytes hold the scene label; description begins at
		// offset 14 in captured GLD scene metadata. Preserve descriptions,
		// crossfade metadata, and the rest of the 320-byte header.
		if (!preserveMetadata) {
			metadata.fill(0, 0, 14)
			Buffer.from(`Scene ${destination}`, 'ascii').copy(metadata, 0)
		}
		let frames = 0
		await this.send(0x0105, u16(destination))
		progress?.(++frames) // start destination write
		for (const chunk of [metadata, ...scene.slice(1)]) {
			await this.send(0x0106, chunk)
			progress?.(++frames)
		}
		await this.send(0x0114, Buffer.alloc(0))
		progress?.(++frames)
		await this.send(0x0116, Buffer.concat([u16(destination), Buffer.alloc(2), u16(filter.length)]))
		progress?.(++frames)
		await this.send(0x0116, filter)
		progress?.(frames + 1)
		this.log(
			`Uploaded Scene ${destination}: ${metadata.length + scene.slice(1).reduce((n, b) => n + b.length, 0)} scene bytes + ${filter.length} filter bytes; awaiting readback`,
		)
	}
	async close(): Promise<void> {
		this.socket.destroy()
	}
}

/** DEV108 firmware-path diagnostic. Optionally prime the SAME AH-Net session
 * with a normal stored scene read before issuing the read-only Scene 0 request.
 * This checks whether the transport can actually deliver full-sized scene data,
 * rather than confusing a missing scene response with a registration issue.
 * If control read fails, abort rather than issue another command on an
 * uncertain/incomplete session. No writes occur in this function.
 */
export async function probeLiveSceneRead(
	host: string,
	log: (message: string) => void,
	controlScene?: number,
): Promise<{ hash?: string; bytes: number; chunks: number[]; frames: number; emptyFrames: number }> {
	if (controlScene !== undefined && !validScene(controlScene)) throw new Error('DEV108 control scene must be 1–500')
	let lastError: Error | undefined
	for (let attempt = 1; attempt <= 3; attempt++) {
		const link = new PatchLink(host, log)
		let opened = false
		try {
			log(`DEV108 REGISTRATION ATTEMPT ${attempt}/3: isolated AH-Net Patch Manager, read-only`)
			await link.open()
			opened = true
			log('DEV108 REGISTERED: dual Patch Manager registration succeeded')
			if (controlScene !== undefined) {
				log(`DEV108 CONTROL READ: request known stored Scene ${controlScene} on the SAME AH-Net session before Scene 0`)
				const stored = await link.readScene(controlScene)
				log(
					`DEV108 CONTROL VERIFIED: Scene ${controlScene} delivered all 6 chunks (${stored.map((b) => b.length).join('+')}); verifies full-size data transport works; NO writes`,
				)
			} else {
				log('DEV108 CONTROL SKIPPED: testing Scene 0 without a stored-scene control')
			}
			return await link.inspectLiveResponse()
		} catch (error) {
			lastError = error instanceof Error ? error : new Error(String(error))
			log(
				`DEV108 ${opened ? 'READ' : 'REGISTRATION/HANDSHAKE'} FAILED attempt ${attempt}: ${lastError.message}; NO writes`,
			)
			if (opened || attempt === 3) break
		} finally {
			await link.close()
		}
		await new Promise((resolve) => setTimeout(resolve, 1500))
	}
	throw lastError ?? new Error('DEV108 unable to observe live mixer response')
}

/** DEV114: a genuine complete stored-scene read on the SAME AH-Net session
 * immediately precedes the special 0x0104 / 0x0000 request. DEV108 used
 * Scene 58 as the priming scene, which DEV113 demonstrated returns a blank
 * metadata header and NO scene body. Scene 56 fully transferred in DEV113.
 * This test distinguishes a "session was never primed" hypothesis from
 * a missing/unsupported live current-mix operation. ALL READ ONLY.
 */
export async function probeLiveAfterVerifiedStoredScene(
	host: string,
	log: (message: string) => void,
): Promise<{
	controlHash: string
	controlBytes: number
	hash?: string
	bytes: number
	chunks: number[]
	frames: number
	emptyFrames: number
}> {
	const link = new PatchLink(host, log)
	try {
		log('DEV114 CONNECT: new Patch Manager AH-Net session; no scene writes')
		await link.open()
		log('DEV114 STORED CONTROL REQUEST: reading verified saved Scene 56 FIRST on SAME connection')
		const chunks = await link.readScene(56)
		const control = Buffer.concat(chunks.slice(1))
		const controlHash = sha(control)
		log(
			`DEV114 CONTROL VERIFIED: saved Scene 56 read fully on same session, dataBytes=${control.length}, fingerprint=${controlHash}; now requesting live/current settings`,
		)
		// Reuse the same PatchLink, client ID and socket. DO NOT reopen.
		const live = await link.inspectLiveResponse('DEV114')
		log(
			`DEV114 RESULT: control=VERIFIED(${control.length} bytes), live=${live.hash ? 'FULL_CANDIDATE' : 'UNAVAILABLE'}, liveFrames=${live.frames}, liveEmptyFrames=${live.emptyFrames}, liveBytes=${live.bytes}; read-only, Store disabled`,
		)
		return { controlHash, controlBytes: control.length, ...live }
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		log(`DEV114 ERROR: ${message}; ${link.transportState()}; no writes`)
		throw error
	} finally {
		await link.close()
	}
}

/** DEV109: registered Patch Manager plus Editor-style event declarations.
 * Investigates whether lacking these announcements explains the empty Scene 0
 * response in DEV106-108. All operations are registration and READ-ONLY scene
 * request; no scene slots, faders, or mutes are written.
 */
export async function probeEditorRegisteredLiveScene(
	host: string,
	log: (message: string) => void,
): Promise<{ hash?: string; bytes: number; chunks: number[]; frames: number; emptyFrames: number }> {
	let lastError: Error | undefined
	for (let attempt = 1; attempt <= 3; attempt++) {
		const link = new PatchLink(host, log)
		let registered = false
		try {
			log(`DEV109 SESSION ATTEMPT ${attempt}/3: isolated read-only Patch Manager client`)
			await link.open()
			registered = true
			log('DEV109 PATCH MANAGER REGISTERED: dual registry confirmation succeeded')
			await link.announceEditorPatchEvents()
			log('DEV109 EDITOR EVENT ANNOUNCEMENTS COMPLETE: comparing Scene 0 response with DEV108 baseline')
			return await link.inspectLiveResponse('DEV109')
		} catch (error) {
			lastError = error instanceof Error ? error : new Error(String(error))
			log(`DEV109 ${registered ? 'PROBE' : 'CONNECTION'} FAILURE ${attempt}: ${lastError.message}; NO scene writes`)
			if (registered || attempt === 3) break
		} finally {
			await link.close()
		}
		await new Promise((resolve) => setTimeout(resolve, 1500))
	}
	throw lastError ?? new Error('DEV109 diagnostic failed')
}

/** DEV104: Observe native console Store traffic without a prerequisite scene read.
 * Only the Patch Manager handshake/registration is transmitted. All subsequent
 * traffic is passive; no scene reads, scene writes or parameter writes.
 * Absence of events is inconclusive because Store may be internal to the mixer.
 */
export async function watchPhysicalSceneStore(
	host: string,
	scene: number,
	observeMs: number,
	log: (message: string) => void,
): Promise<{ eventCount: number; uniquePatterns: number }> {
	if (!validScene(scene)) throw new Error('Choose a disposable scene number 1–500')
	if (!Number.isInteger(observeMs) || observeMs < 5000 || observeMs > 60000)
		throw new Error('Invalid observation window')
	const link = new PatchLink(host, log)
	try {
		log(`DEV104 CONNECTING: passive observer for physical Store of Scene ${scene}; no baseline scene read required.`)
		await link.open()
		log(
			`DEV104 OBSERVING: press STORE on GLD-80 touchscreen for Scene ${scene} NOW; listening ${Math.ceil(observeMs / 1000)} seconds. NO scene read/write or parameter write.`,
		)
		let eventCount = 0
		let logged = 0
		let ignoredMeter = 0
		const patterns = new Set<string>()
		const deadline = Date.now() + observeMs
		while (Date.now() < deadline) {
			let frame: Buffer
			try {
				frame = await link.nextFrame(Math.min(1000, Math.max(50, deadline - Date.now())))
			} catch (error) {
				if (error instanceof Error && error.message === 'Timed out waiting for AH-Net frame') continue
				throw error
			}
			eventCount++
			const opcode = frame.readUInt16BE(7)
			const payload = bytesFromFrame(frame)
			if (opcode === 0x1000 && payload.length > 100) {
				ignoredMeter++
				continue
			}
			const signature = `${frame.subarray(3, 9).toString('hex')}/${payload.length}/${payload.subarray(0, 12).toString('hex')}`
			if (patterns.has(signature)) continue
			patterns.add(signature)
			if (logged < 60) {
				logged++
				log(
					`DEV104 RX ${logged}: ${decodeFrame(frame)} payloadPrefix=${payload.subarray(0, 48).toString('hex')} payloadSha=${sha(payload)}`,
				)
			}
		}
		log(
			`DEV104 OBSERVATION COMPLETE: ${eventCount} frames; ${patterns.size} unique non-meter patterns; ${ignoredMeter} large metering frames ignored; ${logged} sample frames logged.`,
		)
		log(
			'DEV104 READ-ONLY: No scene reads/writes or mixer parameter writes. No Store event does NOT prove remote Store is impossible.',
		)
		return { eventCount, uniquePatterns: patterns.size }
	} finally {
		await link.close()
	}
}

/** DEV110: read a numbered stored scene using the EXACT same PatchLink.open +
 * readScene path as verified Copy Scene. No scene or parameter writes. */
export async function readStoredSceneDiagnostic(
	host: string,
	scene: number,
	log: (message: string) => void,
): Promise<{ hash: string; bytes: number; chunks: number[] }> {
	if (!validScene(scene)) throw new Error('DEV110 control scene must be 1–500')
	const link = new PatchLink(host, log)
	link.enableTransportTrace()
	try {
		log(
			`DEV113 CONTROL CONNECT: full TCP-level diagnostic using unchanged Copy Scene read path for saved Scene ${scene}`,
		)
		await link.open()
		log(`DEV113 CONTROL REQUEST: reading saved Scene ${scene} via 0x0104 (READ ONLY)`)
		const chunks = await link.readScene(scene)
		const content = Buffer.concat(chunks.slice(1))
		const result = { hash: sha(content), bytes: content.length, chunks: chunks.map((chunk) => chunk.length) }
		log(
			`DEV113 CONTROL VERIFIED: Scene ${scene} chunks=${result.chunks.join('+')} contentBytes=${result.bytes} fingerprint=${result.hash}; NO writes`,
		)
		log(`DEV113 TCP FINAL: ${link.transportState()}`)
		return result
	} catch (error) {
		log(`DEV113 TRANSPORT AT FAILURE: ${link.transportState()}`)
		throw error
	} finally {
		await link.close()
	}
}

type CopySourceCache = { scene?: Buffer[]; filter?: Buffer }

export async function copySceneLive(
	host: string,
	source: number,
	destination: number,
	log: (message: string) => void,
	progress?: (stage: 'reading' | 'copying' | 'verifying', percent: number) => void,
	valid: () => boolean = () => true,
	cache?: CopySourceCache,
	beforeWrite?: BeforeSceneWrite,
): Promise<boolean> {
	if (!validScene(source) || !validScene(destination)) throw new Error('Scene numbers must be 1–500')
	if (source === destination) throw new Error('Source and destination must differ')
	let link = new PatchLink(host, log)
	let started = false
	let verifiedBackup: ReturnType<BeforeSceneWrite> = undefined
	try {
		if (!valid()) throw new Error('Copy invalidated before read')
		await link.open()
		const sourceData =
			cache?.scene ?? (await link.readScene(source, (n) => progress?.('reading', Math.floor((n * 30) / 7))))
		const filter = cache?.filter ?? (await link.readFilter(source))
		if (cache) {
			cache.scene = sourceData
			cache.filter = filter
		}
		if (!valid()) throw new Error('Copy invalidated before write')
		progress?.('reading', 30)
		if (beforeWrite) {
			await link.close()
			const original = await readSceneImage(host, destination, log)
			if (!valid()) throw new Error('Copy invalidated before backup')
			verifiedBackup = beforeWrite(destination, original)
			link = new PatchLink(host, log)
			await link.open()
		}
		if (!valid()) throw new Error('Copy invalidated before write')
		started = true
		progress?.('copying', 30)
		await link.writeScene(destination, sourceData, filter, false, (n) =>
			progress?.('copying', 30 + Math.floor((n * 40) / 10)),
		)
		await link.close()
		progress?.('verifying', 70)
		await verifyFreshStoreReadback(
			async () => {
				const reader = new PatchLink(host, log)
				try {
					await reader.open()
					return {
						scene: await reader.readScene(destination, (n) => progress?.('verifying', 70 + Math.floor((n * 25) / 7))),
						filter: await reader.readFilter(destination),
					}
				} finally {
					await reader.close()
				}
			},
			(actual) => {
				if (
					actual.scene.length !== sourceData.length ||
					!sourceData.slice(1).every((b, i) => b.equals(actual.scene[i + 1]))
				)
					throw new Error('Copy content differs')
				if (!actual.filter.equals(filter)) throw new Error('Copy recall filter differs')
				if (typeof verifiedBackup === 'function') verifiedBackup(actual)
				log(`COPY VERIFIED: Scene ${source} -> ${destination}; scene payload and recall filter match mixer readback`)
			},
			valid,
			log,
		)
		progress?.('verifying', 100)
		return true
	} catch (e) {
		throw new Error(`${started ? 'WRITE MAY HAVE OCCURRED' : 'NO WRITE SENT'}: ${String(e)}`, { cause: e })
	} finally {
		await link.close()
	}
}

/** One frozen source, sequential verified destination writes. Never retry a write. */
export async function copySceneBatch(
	host: string,
	source: number,
	destinations: readonly number[],
	log: (message: string) => void,
	progress: (
		stage: 'reading' | 'copying' | 'verifying',
		percent: number,
		destination: number,
		localPercent: number,
	) => void,
	valid: () => boolean,
	onVerified: (destination: number) => void,
	beforeWrite?: BeforeSceneWrite,
): Promise<void> {
	const targets = [...destinations]
	if (
		!validScene(source) ||
		!targets.length ||
		targets.some((d) => !validScene(d) || d === source) ||
		new Set(targets).size !== targets.length
	)
		throw new Error('NO WRITE SENT: invalid batch selection')
	const cache: CopySourceCache = {}
	for (let i = 0; i < targets.length; i++) {
		const destination = targets[i]
		log(`DEV160 BATCH ${i + 1}/${targets.length}: ${source} → ${destination}`)
		if (!valid()) throw new Error('NO WRITE SENT: batch invalidated before next destination')
		progress('reading', Math.floor((i * 100) / targets.length), destination, 0)
		await copySceneLive(
			host,
			source,
			destination,
			log,
			(stage, p) => progress(stage, Math.floor((i * 100 + p) / targets.length), destination, p),
			valid,
			cache,
			beforeWrite,
		)
		onVerified(destination)
	}
}

/**
 * Store current mix is not a copy of the last recalled scene. The captures
 * reveal that GLD Editor uploads its own current-mix cache. We do not yet
 * have a reliable way to retrieve that complete cache from the console.
 * This explicitly reports unsupported rather than overwriting a scene with
 * stale stored data (DEV86's mistake).
 */
export async function storeCurrentMix(
	_host: string,
	destination: number,
	_log: (message: string) => void,
): Promise<never> {
	if (!validScene(destination)) throw new Error('Invalid scene number')
	throw new Error(
		'Store current mix cannot be performed safely: GLD Editor uploads the entire live mix snapshot, which Companion does not have. No mixer write was sent.',
	)
}

/** DEV116: read and audit saved-scene structure, never upload or recall. */
export async function auditSavedSceneRecords(
	host: string,
	scene: number,
	log: (message: string) => void,
): Promise<{ hash: string; bytes: number; records: SceneRecord[] }> {
	if (!validScene(scene)) throw new Error('Scene must be 1–500')
	const link = new PatchLink(host, log)
	try {
		await link.open()
		const chunks = await link.readScene(scene)
		const content = Buffer.concat(chunks.slice(1))
		const records = parseSceneRecords(content)
		if (!serializeSceneRecords(records).equals(content)) throw new Error('Scene record roundtrip mismatch')
		const hash = sha(content)
		log(
			`DEV116 AUDIT: Scene ${scene} bytes=${content.length} records=${records.length} fingerprint=${hash} roundtrip=EXACT; saved scene only`,
		)
		for (const name of ['Input Mixer', 'AutoMicMixer', 'Mix Mixer', 'DCA Levels and Mutes']) {
			const record = records.find((r) => r.name === name)
			if (record)
				log(
					`DEV116 RECORD: ${name} start=${record.offset} bodyBytes=${record.body.length} fingerprint=${sha(record.body)}`,
				)
		}
		// These offsets are evidence from the Nov 24 capture, not a general mapping.
		if (scene === 58)
			log(
				`DEV116 CAPTURE CHECK: ${hash === '9b455bd0e4b1' ? 'MATCHES SECOND STORE' : 'DIFFERS FROM SECOND STORE (scene may have changed)'}`,
			)
		return { hash, bytes: content.length, records }
	} finally {
		await link.close()
	}
}

/** DEV132: first write experiment. Fixed destination and independent Editor oracle.
 * No automatic retry of writes, no recall. Preserve destination metadata/filter. */
export function prepareExperimentalStore(
	reference: Buffer,
	candidate: Buffer,
	oracle: Buffer,
	target: Buffer[],
): Buffer[] {
	if (
		reference.length !== 64981 ||
		candidate.length !== reference.length ||
		oracle.length !== reference.length ||
		reference.equals(candidate) ||
		!candidate.equals(oracle)
	)
		throw new Error('Candidate must differ from Scene 58 and exactly match independent Scene 60')
	const r = parseSceneRecords(reference),
		c = parseSceneRecords(candidate),
		o = parseSceneRecords(oracle)
	if (r.length !== 767 || c.length !== r.length || o.length !== r.length || !serializeSceneRecords(c).equals(candidate))
		throw new Error('Unsupported scene layout')
	if (
		target.length !== 6 ||
		target[0].length !== 320 ||
		target.slice(1, 5).some((b) => b.length !== 15000) ||
		target[5].length !== 4981
	)
		throw new Error('Scene 59 must already exist with matching layout')
	const t = parseSceneRecords(Buffer.concat(target.slice(1)))
	if (
		t.length !== r.length ||
		r.some((v, i) =>
			[c[i], o[i], t[i]].some(
				(w) => !w || w.name !== v.name || w.offset !== v.offset || w.body.length !== v.body.length,
			),
		)
	)
		throw new Error('Scene layout mismatch')
	return [
		Buffer.from(target[0]),
		...Array.from({ length: 5 }, (_, i) => Buffer.from(candidate.subarray(i * 15000, (i + 1) * 15000))),
	]
}
/** Fresh transport for every verification attempt. Never retry a write. */
export async function verifyFreshStoreReadback<T>(
	read: () => Promise<T>,
	verify: (actual: T) => void,
	valid: () => boolean,
	log: (m: string) => void,
	sleep: (ms: number) => Promise<void> = async (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
	// Fresh readback only: never resend a write. Early success requires the same exact checks.
	const delays = [750, 1250, 1500, 2000, 2500]
	const started = Date.now()
	for (let i = 0; i < delays.length; i++) {
		if (!valid()) throw new Error('Verification invalidated after write')
		await sleep(delays[i])
		if (!valid()) throw new Error('Verification invalidated after write')
		try {
			const actual = await read()
			if (!valid()) throw new Error('Verification invalidated during read')
			verify(actual)
			log(
				`DEV152 READBACK VERIFIED attempt=${i + 1}/${delays.length} elapsedMs=${Date.now() - started} waitMs=${delays[i]}`,
			)
			return
		} catch (e) {
			if (!valid()) throw new Error('Verification invalidated during read', { cause: e })
			log(`DEV152 FRESH READBACK ${i + 1}/${delays.length} waitMs=${delays[i]} ${String(e)}`)
		}
	}
	throw new Error('Readback did not verify')
}
async function readFresh59(host: string, log: (m: string) => void): Promise<{ scene: Buffer[]; filter: Buffer }> {
	const reader = new PatchLink(host, log)
	try {
		await reader.open()
		const scene = await reader.readScene(59)
		const filter = await reader.readFilter(59)
		return { scene, filter }
	} finally {
		await reader.close()
	}
}
/** Read-only inspection of the previous DEV132 write. Filter hash is reported,
 * not claimed preserved, because DEV132 did not log its original hash. */
export async function inspectPreviousStore59(
	host: string,
	valid: () => boolean,
	log: (m: string) => void,
): Promise<void> {
	await verifyFreshStoreReadback(
		async () => readFresh59(host, log),
		(actual) => {
			const content = sha(Buffer.concat(actual.scene.slice(1))),
				metadata = sha(actual.scene[0])
			log(
				`DEV133 PREVIOUS STORE content=${content} metadata=${metadata} filter=${sha(actual.filter)} filterBytes=${actual.filter.length}`,
			)
			if (content !== '13c77b38e78a' || metadata !== '61a8861fb19e' || actual.filter.length !== 1240)
				throw new Error('Previous DEV132 fingerprint or filter length differs')
			log(
				'DEV133 PREVIOUS STORE MATCH: content and metadata fingerprints match DEV132 log; filter readable, original filter hash unknown; NO writes or recall',
			)
		},
		valid,
		log,
	)
}
export async function experimentalStore59(
	host: string,
	reference: Buffer,
	candidate: Buffer,
	valid: () => boolean,
	log: (m: string) => void,
	beforeWrite?: BeforeSceneWrite,
): Promise<void> {
	const link = new PatchLink(host, log)
	let started = false
	try {
		await link.open()
		const fresh = await link.readScene(58),
			oracle = await link.readScene(60),
			target = await link.readScene(59),
			filter = await link.readFilter(59)
		if (!Buffer.concat(fresh.slice(1)).equals(reference)) throw new Error('Scene 58 changed during test')
		const upload = prepareExperimentalStore(reference, candidate, Buffer.concat(oracle.slice(1)), target)
		if (!valid()) throw new Error('Experiment invalidated before write')
		const verifiedBackup = beforeWrite?.(59, { scene: target, filter })
		if (!valid()) throw new Error('Invalidated before write')
		log(
			`DEV133 WRITE START Scene 59 candidate=${sha(candidate)} previous=${sha(Buffer.concat(target.slice(1)))} metadata=${sha(upload[0])} filter=${sha(filter)}; no recall`,
		)
		started = true
		await link.writeScene(59, upload, filter, true)
		await link.close()
		await verifyFreshStoreReadback(
			async () => readFresh59(host, log),
			(actual) => {
				if (actual.scene.length !== upload.length || !actual.scene.every((b, j) => b.equals(upload[j])))
					throw new Error('Scene content or metadata differs')
				if (!actual.filter.equals(filter)) throw new Error('Recall filter differs')
				if (typeof verifiedBackup === 'function') verifiedBackup(actual)
				log(`DEV133 STORE VERIFIED Scene 59 fingerprint=${sha(candidate)} content + metadata + filter exact; no recall`)
			},
			valid,
			log,
		)
	} catch (e) {
		throw new Error(
			`${started ? 'WRITE MAY HAVE OCCURRED; inspect Scene 59 before reuse' : 'NO WRITE SENT'}: ${String(e)}`,
			{ cause: e },
		)
	} finally {
		await link.close()
	}
}

/** DEV134: explicitly acknowledged partial-template Store, no Editor oracle.
 * Unknown bytes come from the template, not the live mixer. Never auto-recall. */
export function validateStandaloneDestination(
	template: number,
	destination: number,
	confirmation: string,
	allowSame = false,
): boolean {
	return (
		validScene(template) &&
		validScene(destination) &&
		(allowSame || template !== destination) &&
		confirmation === `OVERWRITE ${destination} PARTIAL`
	)
}
export function prepareStandaloneStore(reference: Buffer, candidate: Buffer, target: Buffer[]): Buffer[] {
	if (candidate.length !== reference.length || reference.length <= 60000 || reference.length >= 75000)
		throw new Error('Unsupported template or candidate size')
	const r = parseSceneRecords(reference),
		c = parseSceneRecords(candidate)
	const layout = inputSceneLayout(r)
	if (
		inputSceneLayout(c) !== layout ||
		c.length !== r.length ||
		!serializeSceneRecords(r).equals(reference) ||
		!serializeSceneRecords(c).equals(candidate)
	)
		throw new Error('Unsupported scene layout')
	if (
		layout === 'short' &&
		!r.find((x) => x.name === 'AutoMicMixer')!.body.equals(c.find((x) => x.name === 'AutoMicMixer')!.body)
	)
		throw new Error('Short AutoMicMixer must remain opaque and unchanged')
	if (
		target.length !== 6 ||
		target[0].length !== 320 ||
		target.slice(1, 5).some((b) => b.length !== 15000) ||
		target[5].length !== reference.length - 60000
	)
		throw new Error('Destination must already exist with matching layout')
	const t = parseSceneRecords(Buffer.concat(target.slice(1)))
	if (
		t.length !== r.length ||
		r.some((v, i) =>
			[c[i], t[i]].some((w) => !w || w.name !== v.name || w.offset !== v.offset || w.body.length !== v.body.length),
		)
	)
		throw new Error('Scene layout mismatch')
	return [
		Buffer.from(target[0]),
		...Array.from({ length: 5 }, (_, i) => Buffer.from(candidate.subarray(i * 15000, (i + 1) * 15000))),
	]
}
export async function standaloneTemplateStore(
	host: string,
	template: number,
	destination: number,
	confirmation: string,
	reference: Buffer,
	candidate: Buffer,
	valid: () => boolean,
	log: (m: string) => void,
	allowSame = false,
	stage?: (phase: 'storing' | 'verifying') => void,
	beforeWrite?: BeforeSceneWrite,
): Promise<boolean> {
	if (!validateStandaloneDestination(template, destination, confirmation, allowSame))
		throw new Error('NO WRITE SENT: invalid destination or explicit partial overwrite confirmation')
	const link = new PatchLink(host, log)
	let started = false
	try {
		await link.open()
		const fresh = await link.readScene(template),
			target = template === destination ? fresh : await link.readScene(destination),
			filter = await link.readFilter(destination)
		if (!Buffer.concat(fresh.slice(1)).equals(reference)) throw new Error('Template changed during snapshot')
		if (filter.length !== 1240) throw new Error('Unsupported destination filter size')
		const upload = prepareStandaloneStore(reference, candidate, target)
		if (!valid()) throw new Error('Experiment invalidated before write')
		// The freshly read target, layout and filter were validated above. A byte-identical
		// candidate needs no upload (metadata and filter remain untouched).
		if (upload.length === target.length && upload.every((b, i) => b.equals(target[i]))) {
			log(
				`DEV136 ALREADY MATCHES Scene ${destination} fingerprint=${sha(candidate)} metadata=${sha(upload[0])} filter=${sha(filter)}; NO WRITE SENT; PARTIAL TEMPLATE`,
			)
			return false
		}
		const verifiedBackup = beforeWrite?.(destination, { scene: target, filter })
		if (!valid()) throw new Error('Invalidated before write')
		log(
			`DEV134 WRITE START Scene ${destination} template=${template} candidate=${sha(candidate)} previous=${sha(Buffer.concat(target.slice(1)))} metadata=${sha(upload[0])} filter=${sha(filter)}; PARTIAL TEMPLATE; no recall`,
		)
		started = true
		stage?.('storing')
		await link.writeScene(destination, upload, filter, true)
		await link.close()
		stage?.('verifying')
		await verifyFreshStoreReadback(
			async () => {
				const reader = new PatchLink(host, log)
				try {
					await reader.open()
					return { scene: await reader.readScene(destination), filter: await reader.readFilter(destination) }
				} finally {
					await reader.close()
				}
			},
			(actual) => {
				if (actual.scene.length !== upload.length || !actual.scene.every((b, j) => b.equals(upload[j])))
					throw new Error('Scene content or metadata differs')
				if (!actual.filter.equals(filter)) throw new Error('Recall filter differs')
				if (typeof verifiedBackup === 'function') verifiedBackup(actual)
				log(
					`DEV134 STORE VERIFIED Scene ${destination} fingerprint=${sha(candidate)} metadata=${sha(upload[0])} filter=${sha(filter)}; content + metadata + filter exact; PARTIAL TEMPLATE; no recall`,
				)
			},
			valid,
			log,
		)
		return true
	} catch (e) {
		throw new Error(
			`${started ? 'WRITE MAY HAVE OCCURRED; inspect destination before recall' : 'NO WRITE SENT'}: ${String(e)}`,
			{ cause: e },
		)
	} finally {
		await link.close()
	}
}

/** Create a new scene using a verified populated template; never infer blank from timeout. */
export async function createBlankStore(
	host: string,
	template: number,
	destination: number,
	reference: Buffer,
	candidate: Buffer,
	valid: () => boolean,
	log: (m: string) => void,
	stage?: (phase: 'storing' | 'verifying') => void,
	beforeWrite?: BeforeSceneWrite,
): Promise<boolean> {
	if (!validScene(template) || !validScene(destination) || template === destination)
		throw new Error('NO WRITE SENT: invalid blank template')
	const link = new PatchLink(host, log)
	let started = false
	try {
		await link.open()
		const fresh = await link.readScene(template),
			filter = await link.readFilter(template)
		if (!Buffer.concat(fresh.slice(1)).equals(reference) || filter.length !== 1240)
			throw new Error('Blank template changed or unsupported filter')
		const upload = prepareStandaloneStore(reference, candidate, fresh)
		upload[0].fill(0, 0, 14)
		Buffer.from(`Scene ${destination}`, 'ascii').copy(upload[0])
		await link.close()
		const check = new PatchLink(host, log)
		try {
			await check.open()
			try {
				await check.readScene(destination)
				throw new Error('Destination no longer blank')
			} catch (e) {
				if (!(e instanceof BlankSceneError)) throw e
			}
		} finally {
			await check.close()
		}
		const writer = new PatchLink(host, log)
		let verifiedBackup: ReturnType<BeforeSceneWrite> = undefined
		try {
			await writer.open()
			if (!valid()) throw new Error('Invalidated before blank write')
			verifiedBackup = beforeWrite?.(destination, null)
			if (!valid()) throw new Error('Invalidated before blank write')
			started = true
			stage?.('storing')
			await writer.writeScene(destination, upload, filter, true)
		} finally {
			await writer.close()
		}
		stage?.('verifying')
		await verifyFreshStoreReadback(
			async () => {
				const reader = new PatchLink(host, log)
				try {
					await reader.open()
					return { scene: await reader.readScene(destination), filter: await reader.readFilter(destination) }
				} finally {
					await reader.close()
				}
			},
			(actual) => {
				if (
					actual.scene.length !== upload.length ||
					!actual.scene.every((b, i) => b.equals(upload[i])) ||
					!actual.filter.equals(filter)
				)
					throw new Error('New scene readback mismatch')
				if (typeof verifiedBackup === 'function') verifiedBackup(actual)
			},
			valid,
			log,
		)
		log(
			`DEV163 CREATED Scene ${destination} using template ${template}; mapped live state + inherited template settings/filter; verified`,
		)
		return true
	} catch (e) {
		throw new Error(`${started ? 'WRITE MAY HAVE OCCURRED' : 'NO WRITE SENT'}: ${String(e)}`, { cause: e })
	} finally {
		await link.close()
	}
}

/** Read exact saved data, including recall filter; only a confirmed zero header means blank. */
export async function readSceneImage(
	host: string,
	destination: number,
	log: (m: string) => void,
): Promise<SceneImage | null> {
	if (!validScene(destination)) throw new Error('Invalid destination')
	const link = new PatchLink(host, log)
	try {
		await link.open()
		let scene: Buffer[]
		try {
			scene = await link.readScene(destination)
		} catch (e) {
			if (e instanceof BlankSceneError) return null
			throw e
		}
		const image = { scene, filter: await link.readFilter(destination) }
		validateImage(image)
		return image
	} finally {
		await link.close()
	}
}
export async function restoreSceneImage(
	host: string,
	destination: number,
	image: SceneImage,
	valid: () => boolean,
	log: (m: string) => void,
	beforeWrite: BeforeSceneWrite,
): Promise<void> {
	validateImage(image)
	let started = false
	const writer = new PatchLink(host, log)
	try {
		if (!valid()) throw new Error('Restore invalidated')
		const original = await readSceneImage(host, destination, log)
		await writer.open()
		if (!valid()) throw new Error('Restore invalidated')
		const verifiedBackup = beforeWrite(destination, original)
		if (!valid()) throw new Error('Restore invalidated')
		started = true
		await writer.writeScene(destination, image.scene, image.filter, true)
		await writer.close()
		await verifyFreshStoreReadback(
			async () => readSceneImage(host, destination, log),
			(actual) => {
				if (!actual || !actual.scene.every((b, i) => b.equals(image.scene[i])) || !actual.filter.equals(image.filter))
					throw new Error('Restore differs from backup')
				if (typeof verifiedBackup === 'function') verifiedBackup(actual)
			},
			valid,
			log,
		)
		log(`DEV167 RESTORE VERIFIED Scene ${destination}; exact scene, metadata and filter; no recall`)
	} catch (e) {
		throw new Error(`${started ? 'WRITE MAY HAVE OCCURRED; inspect destination' : 'NO WRITE SENT'}: ${String(e)}`, {
			cause: e,
		})
	} finally {
		await writer.close()
	}
}
