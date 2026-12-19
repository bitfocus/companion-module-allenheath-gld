import { legacyAhnetDisabled } from './protected-read.js'
import { routingEvidenceReadAllowed } from './routing-evidence.js'
import { fullSnapshotReadAllowed } from './full-snapshot.js'
import { processingReadAllowed } from './processing.js'
import net from 'node:net'
import { randomBytes } from 'node:crypto'

// Read-only AH-Net session. Verified against live GLD80Surface V1.51.
// Never sends MIDI, scene, mute, or parameter-write commands.
const PORT = 51321
const FIRST = Buffer.from('F0000100000A5D00040016445220426F78204964656E74696669636174696F6E00F7', 'hex')
const SECOND = Buffer.from(
	'F0000100020A5D010000243139322E3136382E312E3230302F445220426F78204964656E74696669636174696F6E00F7',
	'hex',
)
const SURFACE = Buffer.from('F0000100000A5D0004001B69474C2053757266616365204964656E74696669636174696F6E00F7', 'hex')
const FIRST_REPLY = Buffer.from('F000010A5D0000000200020002F7', 'hex')
// DEV121: the reply tag is allocated per connection (DEV120 hardware: 06,07,08,09,0B).
const validReplyTag = (tag: number) => Number.isInteger(tag) && tag >= 1 && tag <= 255
const faderPrefix = (tag: number) => Buffer.from([0xf0, 0, tag, 0, 0x49, 0, 0x49, 0x16])

export function makeReadRequest(channel: number): Buffer {
	if (!Number.isInteger(channel) || channel < 1 || channel > 48) throw new Error('Invalid input channel')
	const id = channel - 1
	return Buffer.from([0xf0, 0, 1, 0, 0x49, 0, 1, 0, 6, 0, 10, 0, 0, 0, 0x49, 0x16, id, 0x16, id, 0, 1, 0xf7])
}

// Dev38: captured GLD Editor read requests for Mix6 (SUB) and Mix11 (MAIN).
// These are AH-Net parameter IDs, NOT MIDI addresses. The assigned surface ID
// is supplied by registration; the 0x52 seen in the capture is not hardcoded.
export function makeMixReadRequest(parameter: 0x1285 | 0x128a, sid: Buffer): Buffer {
	if (sid.length !== 2) throw new Error('Missing assigned surface ID')
	const param = Buffer.alloc(2)
	param.writeUInt16BE(parameter)
	return Buffer.concat([
		Buffer.from('F00001', 'hex'),
		sid,
		Buffer.from('00010006000A0000', 'hex'),
		sid,
		param,
		param,
		Buffer.from('0001F7', 'hex'),
	])
}

// Dev49: retain a healthy Mix Mixer session across consecutive readbacks.
// Serialize snapshot and button reads to avoid concurrent reads on one socket.
let mixQueue: Promise<void> = Promise.resolve()
export function closeMixMixerSession(): void {
	/* Dev50 sessions close after each read */
}

// Dev45: isolated, opt-in Mix Mixer registration. Captured from GLD Editor.
// Only two parameter READ requests are sent; no fader writes or cache promotion here.
export async function readMixMixerPositions(
	host: string,
	onValue: (parameter: 0x1285 | 0x128a, raw: number) => void,
	log: (message: string) => void,
	only?: 0x1285 | 0x128a,
): Promise<void> {
	const job = mixQueue.then(async () => readMixMixerPositionsSerial(host, onValue, log, only))
	mixQueue = job.catch(() => undefined)
	return job
}

async function readMixMixerPositionsSerial(
	host: string,
	onValue: (parameter: 0x1285 | 0x128a, raw: number) => void,
	log: (message: string) => void,
	only?: 0x1285 | 0x128a,
): Promise<void> {
	log(`DEV55 read-only raw TCP tracing enabled; no fader writes from AH-Net`)
	log(`DEV54 Mix Mixer fresh session parameter=${only ? '0x' + only.toString(16).toUpperCase() : 'MAIN then SUB'}`)
	const socket = legacyAhnetDisabled() as net.Socket
	let pending = Buffer.alloc(0)
	let wake: (() => void) | undefined
	let closed = false
	let failure: Error | undefined
	let rxChunkNumber = 0
	const signal = () => {
		const fn = wake
		wake = undefined
		fn?.()
	}
	socket.on('data', (chunk: Buffer) => {
		rxChunkNumber++
		log(
			`DEV55 TCP RX chunk=${rxChunkNumber} length=${chunk.length} hex=${chunk.subarray(0, 256).toString('hex').toUpperCase()}${chunk.length > 256 ? ' TRUNCATED' : ''}`,
		)
		pending = Buffer.concat([pending, chunk])
		if (pending.length > 8192) {
			failure = new Error('Mix Mixer buffer limit')
			socket.destroy()
		}
		signal()
	})
	socket.on('error', (error: Error) => {
		failure = error
		signal()
	})
	socket.on('close', () => {
		closed = true
		signal()
	})
	async function takeFrame(timeoutMs = 650): Promise<Buffer> {
		const deadline = Date.now() + timeoutMs
		while (true) {
			if (failure) throw failure
			const start = pending.indexOf(Buffer.from('f000', 'hex'))
			if (start > 0) pending = pending.subarray(start)
			if (start < 0 && pending.length > 2) pending = pending.subarray(pending.length - 1)
			if (start >= 0 && pending.length >= 11) {
				const declared = pending.readUInt16BE(9)
				if (!validReplyTag(pending[2]) || declared > 2048) {
					pending = pending.subarray(1)
					continue
				}
				const size = 12 + declared
				if (pending.length >= size) {
					if (pending[size - 1] !== 0xf7) throw new Error('Mix Mixer invalid frame terminator')
					const frame = pending.subarray(0, size)
					pending = pending.subarray(size)
					return frame
				}
			}
			if (closed) throw new Error('Mix Mixer socket closed')
			const remaining = deadline - Date.now()
			if (remaining <= 0) throw new Error('Mix Mixer response timeout')
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					wake = undefined
					resolve()
				}, remaining)
				wake = () => {
					clearTimeout(timer)
					resolve()
				}
			})
		}
	}
	async function takeBytes(count: number): Promise<Buffer> {
		const deadline = Date.now() + 900
		while (pending.length < count) {
			if (failure) throw failure
			if (closed || Date.now() >= deadline) throw new Error('Mix Mixer handshake timeout')
			await new Promise<void>((resolve) => {
				const timer = setTimeout(
					() => {
						wake = undefined
						resolve()
					},
					Math.max(1, deadline - Date.now()),
				)
				wake = () => {
					clearTimeout(timer)
					resolve()
				}
			})
		}
		const result = pending.subarray(0, count)
		pending = pending.subarray(count)
		return result
	}
	try {
		await new Promise<void>((resolve, reject) => {
			socket.connect(PORT, host, resolve)
			socket.once('error', reject)
		})
		const preamble = Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([0xe7])])
		socket.write(preamble)
		const transport = await takeBytes(8)
		if (!transport.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) || transport[7] !== 0xe7)
			throw new Error('Mix Mixer transport handshake rejected')
		const registration = Buffer.from('F00001000000010004000A4D6978204D6978657200F7', 'hex')
		socket.write(registration)
		const reply = await takeFrame(900)
		// Captured assignment F0 00 01 00 01 00 00 00 02 00 02 [ID] F7.
		if (
			reply.length !== 14 ||
			reply[0] !== 0xf0 ||
			reply[1] !== 0 ||
			!validReplyTag(reply[2]) ||
			!reply.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))
		) {
			throw new Error(`Mix Mixer registration not recognized: ${reply.toString('hex').toUpperCase()}`)
		}
		const sid = Buffer.from(reply.subarray(11, 13))
		log(`DEV45 Mix Mixer registered object=0x${sid.toString('hex').toUpperCase()}`)
		await readMixParameters(socket, sid, reply[2], takeFrame, onValue, log, only)
	} finally {
		socket.destroy()
		log('DEV50 Mix Mixer session CLOSED')
	}
}

async function readMixParameters(
	socket: net.Socket,
	sid: Buffer,
	tag: number,
	takeFrame: (timeoutMs?: number) => Promise<Buffer>,
	onValue: (parameter: 0x1285 | 0x128a, raw: number) => void,
	log: (message: string) => void,
	only?: 0x1285 | 0x128a,
): Promise<void> {
	// Dev47: accept only verified position frames, not registration variants.
	let verifiedCount = 0
	// DEV54: request known-good MAIN first, then SUB. The preceding
	// SUB-first sequence returned a 13-byte non-position response for SUB.
	// Do not interpret that short response as a fader position.
	for (const parameter of only ? [only] : ([0x128a, 0x1285] as const)) {
		const expected = Buffer.alloc(2)
		expected.writeUInt16BE(parameter)
		socket.write(makeMixReadRequest(parameter, sid))
		log(
			`DEV47 OUTPUT READ TX parameter=0x${parameter.toString(16).toUpperCase()} object=0x${sid.toString('hex').toUpperCase()}`,
		)
		let matched = false
		try {
			for (let i = 0; i < 8; i++) {
				const frame = await takeFrame(650)
				if (
					frame.length === 14 &&
					frame[0] === 0xf0 &&
					frame[1] === 0 &&
					frame[2] === tag &&
					frame.subarray(3, 5).equals(sid) &&
					frame.subarray(5, 7).equals(sid) &&
					frame.subarray(7, 9).equals(expected) &&
					frame[9] === 0 &&
					frame[10] === 2 &&
					frame[13] === 0xf7
				) {
					const raw = frame.readUInt16BE(11)
					log(
						`DEV47 OUTPUT READ RX parameter=0x${parameter.toString(16).toUpperCase()} raw=0x${raw.toString(16).padStart(4, '0').toUpperCase()} type=0x${frame[2].toString(16)} frame=${frame.toString('hex').toUpperCase()}`,
					)
					onValue(parameter, raw)
					matched = true
					verifiedCount++
					break
				}
				log(
					`DEV55 FRAME DIAGNOSTIC parameter=0x${parameter.toString(16).toUpperCase()} frameBytes=${frame.length} tail=${frame
						.subarray(Math.max(0, frame.length - 8))
						.toString('hex')
						.toUpperCase()}`,
				)
				log(
					`DEV54 non-position response for 0x${parameter.toString(16).toUpperCase()} length=${frame.length} frame=${frame.toString('hex').toUpperCase()} (not promoted to cache)`,
				)
			}
		} catch (error) {
			// One output's failure must not prevent trying the other.
			log(
				`DEV47 OUTPUT UNAVAILABLE parameter=0x${parameter.toString(16).toUpperCase()} reason=${error instanceof Error ? error.message : String(error)}`,
			)
		}
		if (!matched)
			log(`DEV47 OUTPUT NO VERIFIED POSITION parameter=0x${parameter.toString(16).toUpperCase()}; cache unchanged`)
	}
	if (verifiedCount !== (only ? 1 : 2))
		throw new Error(`DEV50 Mix Mixer incomplete read ${verifiedCount}/${only ? 1 : 2}`)
}

// Dev69: verified from the two existing GLD Editor captures.
// Registration name "DCA Levels and Mutes" produces a dynamically assigned
// object ID (0x0047 in both captures). Its 0x1000..0x100F parameters are the
// 16 DCA fader LEVELS. The capture includes 98 Editor writes to 0x1000
// (DCA 1) and 83 writes to 0x1002 (DCA 3), plus 2-byte read replies.
// The 0x0048 object's 22-byte 0x1000..0x1007 state records were DIFFERENT.
// This reader never transmits parameter writes, MIDI, mutes, or scenes.
export function makeDcaLevelReadRequest(index: number, sid: Buffer): Buffer {
	if (!Number.isInteger(index) || index < 1 || index > 16) throw new Error('Invalid DCA number')
	if (sid.length !== 2) throw new Error('Missing assigned DCA object ID')
	const param = Buffer.alloc(2)
	param.writeUInt16BE(0x1000 + index - 1)
	return Buffer.concat([
		Buffer.from('F00001', 'hex'),
		sid,
		Buffer.from('00010006000A0000', 'hex'),
		sid,
		param,
		param,
		Buffer.from('0001F7', 'hex'),
	])
}

export async function readDcaLevelPositions(
	host: string,
	onPosition: (dca: number, raw: number) => void,
	log: (message: string) => void,
	port = PORT, // only overridden by local protocol-replay tests
): Promise<void> {
	const socket = legacyAhnetDisabled() as net.Socket
	let pending = Buffer.alloc(0)
	let wake: (() => void) | undefined
	let failure: Error | undefined
	let closed = false
	let rxChunks = 0
	const signal = () => {
		const cb = wake
		wake = undefined
		cb?.()
	}
	socket.on('data', (chunk: Buffer) => {
		rxChunks++
		if (rxChunks <= 8)
			log(
				`DEV70 DCA TCP RX #${rxChunks} bytes=${chunk.length} hex=${chunk.subarray(0, 80).toString('hex').toUpperCase()}`,
			)
		pending = Buffer.concat([pending, chunk])
		if (pending.length > 8192) {
			failure = new Error('DCA readback buffer limit')
			socket.destroy()
		}
		signal()
	})
	socket.on('error', (error: Error) => {
		failure = error
		signal()
	})
	socket.on('close', () => {
		closed = true
		signal()
	})
	const waitForData = async (deadline: number): Promise<void> => {
		if (failure) throw failure
		if (closed) throw new Error('DCA readback TCP connection closed')
		const remaining = deadline - Date.now()
		if (remaining <= 0) throw new Error('DCA readback response timeout')
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				wake = undefined
				resolve()
			}, remaining)
			wake = () => {
				clearTimeout(timer)
				resolve()
			}
		})
	}
	const takeBytes = async (count: number, ms = 1200): Promise<Buffer> => {
		const deadline = Date.now() + ms
		while (pending.length < count) await waitForData(deadline)
		const bytes = pending.subarray(0, count)
		pending = pending.subarray(count)
		return bytes
	}
	// Every AH-Net frame carries a two-byte LENGTH at bytes 9-10. Parsing by
	// that length preserves raw faders containing 0xF7 (Dev56 fix for SUB).
	const takeFrame = async (ms = 1200): Promise<Buffer> => {
		const deadline = Date.now() + ms
		while (true) {
			if (failure) throw failure
			const start = pending.indexOf(Buffer.from('F000', 'hex'))
			if (start > 0) pending = pending.subarray(start)
			if (pending.length >= 11 && pending[0] === 0xf0 && pending[1] === 0x00) {
				if (!validReplyTag(pending[2])) {
					pending = pending.subarray(1)
					continue
				}
				const declared = pending.readUInt16BE(9)
				if (declared > 2048) {
					pending = pending.subarray(1)
					continue
				}
				const size = 12 + declared
				if (pending.length >= size) {
					if (pending[size - 1] !== 0xf7) {
						pending = pending.subarray(1)
						continue
					}
					const frame = pending.subarray(0, size)
					pending = pending.subarray(size)
					return frame
				}
			} else if (start < 0 && pending.length > 2) {
				pending = pending.subarray(pending.length - 1)
			}
			await waitForData(deadline)
		}
	}
	try {
		await new Promise<void>((resolve, reject) => {
			socket.connect(port, host, resolve)
			socket.once('error', reject)
		})
		socket.write(Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([0xe7])]))
		const handshake = await takeBytes(8)
		log(`DEV70 DCA transport RX ${handshake.toString('hex').toUpperCase()}`)
		if (!handshake.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) || handshake[7] !== 0xe7) {
			throw new Error('DCA transport handshake rejected')
		}
		const name = Buffer.from('DCA Levels and Mutes\0', 'utf8')
		const len = Buffer.alloc(2)
		len.writeUInt16BE(name.length)
		const registration = Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, name, Buffer.from([0xf7])])
		log(`DEV70 DCA registration TX object="DCA Levels and Mutes" bytes=${registration.length}`)
		socket.write(registration)
		let sid: Buffer | undefined
		let tag = 0
		for (let i = 0; i < 6; i++) {
			const frame = await takeFrame(1400)
			log(
				`DEV70 DCA registration RX type=0x${frame[2]?.toString(16).toUpperCase() ?? '?'} length=${frame.length} hex=${frame.toString('hex').toUpperCase().slice(0, 100)}`,
			)
			// DEV70: the live GLD-80 replied to the *working* Mix Mixer registration
			// with type 0x02. Dev69 accepted only type 0x01, so a valid DCA reply
			// of type 0x02 was silently discarded, then the next read timed out.
			if (
				frame.length === 14 &&
				validReplyTag(frame[2]) &&
				frame.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))
			) {
				sid = Buffer.from(frame.subarray(11, 13))
				tag = frame[2]
				break
			}
			log('DEV70 DCA registration ignored unexpected frame (not used as object ID)')
		}
		if (!sid) throw new Error('DCA Levels and Mutes registration reply not received')
		log(`DEV70 DCA REGISTERED dynamicObject=0x${sid.toString('hex').toUpperCase()}`)
		let matched = 0
		for (let dca = 1; dca <= 16; dca++) {
			const param = 0x1000 + dca - 1
			socket.write(makeDcaLevelReadRequest(dca, sid))
			let got = false
			try {
				for (let i = 0; i < 8; i++) {
					const frame = await takeFrame(700)
					if (
						frame.length === 14 &&
						frame[2] === tag &&
						frame.subarray(3, 5).equals(sid) &&
						frame.subarray(5, 7).equals(sid) &&
						frame.readUInt16BE(7) === param &&
						frame.readUInt16BE(9) === 2
					) {
						const raw = frame.readUInt16BE(11)
						onPosition(dca, raw)
						log(
							`DEV70 DCA READ OK dca=${dca} param=0x${param.toString(16).toUpperCase()} raw=0x${raw.toString(16).padStart(4, '0').toUpperCase()}`,
						)
						matched++
						got = true
						break
					}
				}
			} catch (error) {
				log(`DEV70 DCA READ unavailable dca=${dca}: ${error instanceof Error ? error.message : String(error)}`)
			}
			if (!got) log(`DEV70 DCA ${dca} position UNKNOWN (no valid response)`)
		}
		log(`DEV70 DCA READBACK COMPLETE ${matched}/16 received; no fader writes`)
		if (matched === 0) throw new Error('DCA Levels and Mutes returned no level positions')
	} finally {
		socket.destroy()
		log('DEV69 DCA read-only TCP session closed')
	}
}

// DEV71: Independent cold-start MUTE readback. These parameter blocks were
// recovered from the user's two TCP captures and are separate from faders:
//   "Input Mixer"             0x1690..0x16BF = 48 input mute flags.
//       Editor explicitly toggled input parameter 0x16B4 0/1 four times.
//   "DCA Levels and Mutes"   0x1010..0x101F = 16 DCA mute flags.
//       Editor explicitly toggled parameter 0x1010 0/1 four times.
//   "Mix Mixer"              0x12A8+(mix-1) = output mute flag.
//       Captured 1-byte states corresponding to fader 0x1285 (SUB/Mix6),
//       0x128A (Main/Mix11): 0x12AD and 0x12B2 respectively.
// Each operation is a parameter READ (00 01), never a mute/fader write.
// Unknown, malformed, and non-binary responses are not promoted into feedback.
type GldMuteKind = 'input' | 'dca' | 'main' | 'sub'
type MuteReadTarget = { kind: GldMuteKind; index: number; parameter: number }
export type MuteReadbackCoverage = { input: number; dca: number; main: number; sub: number }

export function makeMuteStateReadRequest(parameter: number, sid: Buffer): Buffer {
	if (!Number.isInteger(parameter) || parameter < 0x1000 || parameter > 0xffff || sid.length !== 2) {
		throw new Error('Invalid read-only AH-Net mute request')
	}
	const par = Buffer.alloc(2)
	par.writeUInt16BE(parameter)
	return Buffer.concat([
		Buffer.from('F00001', 'hex'),
		sid,
		Buffer.from('00010006000A0000', 'hex'),
		sid,
		par,
		par,
		Buffer.from('0001F7', 'hex'),
	])
}

async function readMuteObject(
	host: string,
	name: string,
	targets: MuteReadTarget[],
	onState: (kind: GldMuteKind, index: number, muted: boolean) => void,
	log: (msg: string) => void,
	port: number,
): Promise<number> {
	const sock = legacyAhnetDisabled() as net.Socket
	let pending = Buffer.alloc(0)
	let wake: (() => void) | undefined
	let fault: Error | undefined
	let ended = false
	const signal = () => {
		const w = wake
		wake = undefined
		w?.()
	}
	sock.on('data', (chunk: Buffer) => {
		pending = Buffer.concat([pending, chunk])
		if (pending.length > 8192) {
			fault = new Error('Mute snapshot RX buffer exceeded limit')
			sock.destroy()
		}
		signal()
	})
	sock.on('error', (err: Error) => {
		fault = err
		signal()
	})
	sock.on('close', () => {
		ended = true
		signal()
	})
	async function awaitChunk(deadline: number): Promise<void> {
		if (fault) throw fault
		if (ended) throw new Error(`${name}: TCP connection closed`)
		const remaining = deadline - Date.now()
		if (remaining <= 0) throw new Error(`${name}: AH-Net reply timeout`)
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				wake = undefined
				resolve()
			}, remaining)
			wake = () => {
				clearTimeout(timer)
				resolve()
			}
		})
	}
	async function takeBytes(count: number, timeout = 1100): Promise<Buffer> {
		const until = Date.now() + timeout
		while (pending.length < count) await awaitChunk(until)
		const v = Buffer.from(pending.subarray(0, count))
		pending = pending.subarray(count)
		return v
	}
	// Length-delimited frames: the value may legally contain F7, so do not
	// search for the first F7 as an end delimiter (Dev56 regression).
	async function takeFrame(timeout = 900): Promise<Buffer> {
		const until = Date.now() + timeout
		for (;;) {
			if (fault) throw fault
			const at = pending.indexOf(Buffer.from('F000', 'hex'))
			if (at > 0) pending = pending.subarray(at)
			if (pending.length >= 11 && pending[0] === 0xf0 && pending[1] === 0) {
				if (!validSessionTag(pending[2])) {
					pending = pending.subarray(1)
					continue
				}
				const len = pending.readUInt16BE(9)
				if (len > 2048) {
					pending = pending.subarray(1)
					continue
				}
				const size = 12 + len
				if (pending.length >= size) {
					if (pending[size - 1] !== 0xf7) {
						pending = pending.subarray(1)
						continue
					}
					const fr = Buffer.from(pending.subarray(0, size))
					pending = pending.subarray(size)
					return fr
				}
			} else if (at < 0 && pending.length > 2) {
				pending = pending.subarray(pending.length - 1)
			}
			await awaitChunk(until)
		}
	}
	// AH-Net registration reply tag is assigned per TCP session, NOT an enum
	// limited to the 1/2/3/5 values previously seen in the field.
	const validSessionTag = (tag: number) => tag >= 1 && tag <= 255
	let registeredTag: number | undefined
	let count = 0
	try {
		await new Promise<void>((resolve, reject) => {
			sock.connect(port, host, resolve)
			sock.once('error', reject)
		})
		sock.write(Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([0xe7])]))
		const hello = await takeBytes(8)
		if (!hello.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) || hello[7] !== 0xe7) {
			throw new Error(`${name}: AH-Net transport handshake rejected`)
		}
		const label = Buffer.from(name + '\0', 'utf8')
		const len = Buffer.alloc(2)
		len.writeUInt16BE(label.length)
		sock.write(Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, label, Buffer.from([0xf7])]))
		let sid: Buffer | undefined
		for (let tries = 0; tries < 6; tries++) {
			const f = await takeFrame(1200)
			if (
				f.length === 14 &&
				validSessionTag(f[2]) &&
				f.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))
			) {
				sid = Buffer.from(f.subarray(11, 13))
				registeredTag = f[2]
				break
			}
			log(`DEV71 ${name} registration ignored unexpected frame ${f.subarray(0, 24).toString('hex').toUpperCase()}`)
		}
		if (!sid) throw new Error(`${name}: no valid assigned AH-Net object ID`)
		log(
			`DEV72 MUTE OBJECT registered "${name}" tag=0x${registeredTag!.toString(16).toUpperCase().padStart(2, '0')} id=0x${sid.toString('hex').toUpperCase()} reads=${targets.length}`,
		)
		let consecutiveMisses = 0
		for (const target of targets) {
			sock.write(makeMuteStateReadRequest(target.parameter, sid))
			let valid = false
			try {
				for (let attempts = 0; attempts < 8; attempts++) {
					const f = await takeFrame(850)
					// Require the same live session tag as the validated registration.
					if (
						f.length === 13 &&
						f[2] === registeredTag &&
						f.subarray(3, 5).equals(sid) &&
						f.subarray(5, 7).equals(sid) &&
						f.readUInt16BE(7) === target.parameter &&
						f.readUInt16BE(9) === 1
					) {
						if (f[11] === 0 || f[11] === 1) {
							onState(target.kind, target.index, f[11] === 1)
							valid = true
							count++
							log(
								`DEV71 MUTE READ OK ${target.kind} ${target.index} param=0x${target.parameter.toString(16).toUpperCase()} state=${f[11] ? 'muted' : 'unmuted'}`,
							)
						} else
							log(
								`DEV71 ${target.kind} ${target.index}: unknown AH-Net mute byte 0x${f[11].toString(16)}; state left unknown`,
							)
						break
					}
					log(
						`DEV71 ${name} ignored nonmatching reply while reading 0x${target.parameter.toString(16)}: ${f.subarray(0, 24).toString('hex').toUpperCase()}`,
					)
				}
			} catch (err) {
				log(
					`DEV71 MUTE READ unavailable ${target.kind} ${target.index}: ${err instanceof Error ? err.message : String(err)}`,
				)
			}
			consecutiveMisses = valid ? 0 : consecutiveMisses + 1
			// If an object no longer responds, do not hold the snapshot for 40s.
			if (consecutiveMisses >= 3) {
				log(`DEV71 ${name}: three consecutive missing state replies; remaining states stay unknown`)
				break
			}
			await new Promise<void>((r) => setTimeout(r, 15))
		}
		log(`DEV71 MUTE OBJECT COMPLETE "${name}" ${count}/${targets.length} verified read-only flags`)
		return count
	} finally {
		sock.destroy()
	}
}

// Dev74: serialize the existing full snapshot and targeted verification reads.
// The GLD-80 uses an independently registered object per TCP connection; a
// single bounded queue avoids flooding the device with concurrent AH-Net mute
// sessions during startup, scene recalls, and button presses.
let muteQueryTail: Promise<void> = Promise.resolve()
async function queuedMuteRead<T>(task: () => Promise<T>): Promise<T> {
	const result = muteQueryTail.then(task, task)
	muteQueryTail = result.then(
		() => undefined,
		() => undefined,
	)
	return result
}

export async function readMuteState(
	host: string,
	kind: GldMuteKind,
	index: number,
	log: (msg: string) => void,
	mainMixIndex: number,
	subMixIndex: number,
	port = PORT,
): Promise<boolean | undefined> {
	let name: string
	let parameter: number
	if (kind === 'input' && Number.isInteger(index) && index >= 1 && index <= 48) {
		name = 'Input Mixer'
		parameter = 0x1690 + index - 1
	} else if (kind === 'dca' && Number.isInteger(index) && index >= 1 && index <= 16) {
		name = 'DCA Levels and Mutes'
		parameter = 0x1010 + index - 1
	} else if (kind === 'main' && index === 1 && mainMixIndex === 11) {
		name = 'Mix Mixer'
		parameter = 0x12b2
	} else if (kind === 'sub' && index === 1 && subMixIndex === 6) {
		name = 'Mix Mixer'
		parameter = 0x12ad
	} else {
		return Promise.reject(new Error(`Mute readback unavailable for ${kind} ${index}; mixer mapping not verified`))
	}
	return queuedMuteRead(async () => {
		let confirmed: boolean | undefined
		await readMuteObject(
			host,
			name,
			[{ kind, index, parameter }],
			(_kind, _index, muted) => {
				confirmed = muted
			},
			log,
			port,
		)
		return confirmed
	})
}

export async function readMuteStates(
	host: string,
	onState: (kind: GldMuteKind, index: number, muted: boolean) => void,
	log: (msg: string) => void,
	mainMixIndex: number,
	subMixIndex: number,
	port = PORT, // injectable for local protocol-replay test
): Promise<MuteReadbackCoverage> {
	return queuedMuteRead(async () => readMuteStatesSerial(host, onState, log, mainMixIndex, subMixIndex, port))
}

async function readMuteStatesSerial(
	host: string,
	onState: (kind: GldMuteKind, index: number, muted: boolean) => void,
	log: (msg: string) => void,
	mainMixIndex: number,
	subMixIndex: number,
	port: number,
): Promise<MuteReadbackCoverage> {
	const coverage: MuteReadbackCoverage = { input: 0, dca: 0, main: 0, sub: 0 }
	const input: MuteReadTarget[] = Array.from({ length: 48 }, (_, i) => ({
		kind: 'input',
		index: i + 1,
		parameter: 0x1690 + i,
	}))
	const dca: MuteReadTarget[] = Array.from({ length: 16 }, (_, i) => ({
		kind: 'dca',
		index: i + 1,
		parameter: 0x1010 + i,
	}))
	const outputs: MuteReadTarget[] = []
	// The user's Main LCR=Mix11 and SUB=Mix6 assignments were confirmed
	// separately. Do not seed differently configured mixers with assumptions.
	if (mainMixIndex === 11) outputs.push({ kind: 'main', index: 1, parameter: 0x12b2 })
	else log(`DEV71 Main mute unknown: configured Mix${mainMixIndex} differs from captured Mix11 mapping`)
	if (subMixIndex === 6) outputs.push({ kind: 'sub', index: 1, parameter: 0x12ad })
	else log(`DEV71 SUB mute unknown: configured Mix${subMixIndex} differs from captured Mix6 mapping`)
	const groups = [
		{ name: 'Input Mixer', targets: input },
		{ name: 'DCA Levels and Mutes', targets: dca },
		{ name: 'Mix Mixer', targets: outputs },
	]
	for (const group of groups) {
		if (!group.targets.length) continue
		try {
			await readMuteObject(
				host,
				group.name,
				group.targets,
				(kind, index, muted) => {
					coverage[kind]++
					onState(kind, index, muted)
				},
				log,
				port,
			)
		} catch (err) {
			log(
				`DEV71 MUTE OBJECT UNAVAILABLE "${group.name}": ${err instanceof Error ? err.message : String(err)}. Other mute groups still attempted.`,
			)
		}
	}
	log(
		`DEV71 MUTE SYNCHRONIZATION: input=${coverage.input}/48 DCA=${coverage.dca}/16 Main=${coverage.main}/1 SUB=${coverage.sub}/1; total=${coverage.input + coverage.dca + coverage.main + coverage.sub}/66; NO mute/fader writes`,
	)
	return coverage
}

// Experimental read-only object IDs: 0x10 (DCA1), 0x1F (DCA16),
// 0x65 (SUB MIDI Mix6), 0x6A (Main MIDI Mix11). AH-Net IDs NOT verified.
// This deliberately reuses only the input read shape; no writes to parameters.
function makeCandidateReadRequest(id: number): Buffer {
	if (![0x10, 0x1f, 0x65, 0x6a].includes(id)) throw new Error('Candidate not allowlisted')
	const request = makeReadRequest(1)
	request[16] = id
	request[18] = id
	return request
}

export function decodeReadResponse(frame: Buffer, channel: number, tag = frame[2]): number | undefined {
	if (
		frame.length !== 14 ||
		!validReplyTag(tag) ||
		!frame.subarray(0, 8).equals(faderPrefix(tag)) ||
		frame[8] !== channel - 1 ||
		frame[9] !== 0 ||
		frame[10] !== 2 ||
		frame[13] !== 0xf7
	)
		return undefined
	return frame.readUInt16BE(11)
}

// All reads share a bounded stream buffer, so TCP packet coalescing is safe.
// One persistent read-only session per module process. The caller serializes reads.
let activeSession:
	| {
			host: string
			socket: net.Socket
			buffer: Buffer
			wake?: () => void
			failure?: Error
			ended: boolean
			lastUsed: number
	  }
	| undefined
let idleTimer: ReturnType<typeof setTimeout> | undefined
export function closeReadbackSession(): void {
	if (idleTimer) {
		clearTimeout(idleTimer)
		idleTimer = undefined
	}
	if (activeSession) {
		activeSession.socket.destroy()
		activeSession = undefined
	}
}

export async function readRawSnapshot(
	host: string,
	channels: number[],
	onValue: (ch: number, raw: number) => void,
	onStage: (stage: string) => void = () => {},
	calibration?: { channel: number; durationMs: number; intervalMs: number },
	probe?: boolean,
	onMixValue?: (parameter: 0x1285 | 0x128a, raw: number) => void,
	onMuteProbe?: (parameter: number, value: number) => void,
	onDcaState?: (parameter: number, payload: Buffer) => void,
	port = PORT,
): Promise<void> {
	if (
		channels.length < 1 ||
		channels.length > (probe ? 4 : 48) ||
		new Set(channels).size !== channels.length ||
		(probe ? channels.some((ch) => ![17, 32, 102, 107].includes(ch)) : channels.some((ch) => ch < 1 || ch > 48))
	)
		throw new Error('Invalid AH-Net read set')
	if (!probe) channels.forEach(makeReadRequest)
	let surfaceId: Buffer | undefined
	let sessionTag = 0
	let stage = 'connect'
	const setStage = (next: string) => {
		stage = next
		onStage(next)
	}
	setStage('connect')
	// Dev 7: always create a fresh registration per snapshot; persistent reuse timed out on CH1.
	const reuse = false
	if (!reuse) closeReadbackSession()
	const socket = reuse ? activeSession!.socket : (legacyAhnetDisabled() as net.Socket)
	const sessionStartedAt = Date.now()
	const attemptId = `${sessionStartedAt}-${Math.floor(Math.random() * 100000)}`
	onStage(`DEV8 SESSION BEGIN id=${attemptId} strategy=fresh-registration`)
	onStage('DEV7 SESSION: opening fresh read-only AH-Net connection')
	let buffer = reuse ? activeSession!.buffer : Buffer.alloc(0)
	let ended = false
	let wake: (() => void) | undefined
	let failure: Error | undefined
	let snapshotBytesReceived = 0
	let snapshotChunksReceived = 0
	let lastRxAt = 0
	const signal = () => {
		const fn = wake
		wake = undefined
		fn?.()
	}
	// Diagnostics report socket state without logging arbitrary mixer payloads.
	const describeSocket = () =>
		`local=${socket.localAddress ?? '?'}:${socket.localPort ?? '?'} remote=${socket.remoteAddress ?? '?'}:${socket.remotePort ?? '?'} bytesRead=${socket.bytesRead} bytesWritten=${socket.bytesWritten}`
	socket.removeAllListeners('data')
	socket.removeAllListeners('close')
	socket.removeAllListeners('error')
	socket.on('data', (chunk: Buffer) => {
		snapshotBytesReceived += chunk.length
		snapshotChunksReceived++
		lastRxAt = Date.now()
		onStage(
			`RC6 TCP RX: chunk=${chunk.length} snapshotBytes=${snapshotBytesReceived} snapshotChunks=${snapshotChunksReceived} prefix=${chunk.subarray(0, 24).toString('hex').toUpperCase()} (${describeSocket()})`,
		)
		buffer = Buffer.concat([buffer, chunk])
		if (buffer.length > 65536) {
			failure = new Error('AH-Net receive buffer exceeded limit')
			socket.destroy()
		}
		signal()
	})
	socket.on('error', (err: Error) => {
		failure = err
		onStage(`TCP error: ${err.message}`)
		signal()
	})
	socket.on('close', () => {
		ended = true
		onStage(`TCP closed (${describeSocket()})`)
		signal()
	})
	const receive = async (
		match: (b: Buffer) => { length: number; value?: Buffer } | undefined,
		timeout = 5000,
	): Promise<Buffer> => {
		const deadline = Date.now() + timeout
		while (true) {
			if (failure) throw failure
			const found = match(buffer)
			if (found) {
				if (found.length > 0) buffer = buffer.subarray(found.length)
				if (found.value) return found.value
				if (found.length > 0) continue
			}
			if (ended) throw new Error(`AH-Net connection closed at ${stage}; buffered=${buffer.length} bytes`)
			const left = deadline - Date.now()
			if (left <= 0)
				throw new Error(
					`AH-Net reply timed out at ${stage}; buffered=${buffer.length} bytes; prefix=${buffer.subarray(0, 24).toString('hex')}; ${describeSocket()}`,
				)
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					wake = undefined
					resolve()
				}, left)
				wake = () => {
					clearTimeout(timer)
					resolve()
				}
			})
		}
	}
	const exact = async (length: number) =>
		receive((b) => (b.length >= length ? { length, value: b.subarray(0, length) } : undefined))
	// Identification frames have a declared payload length; the assigned tag
	// or object ID can itself contain F7, so do not scan for a delimiter.
	const identificationFrame = async () =>
		receive((b) => {
			if (b.length < 11) return undefined
			const size = 12 + b.readUInt16BE(9)
			if (size > 512) throw new Error('Unexpected identification frame length')
			return b.length >= size ? { length: size, value: b.subarray(0, size) } : undefined
		})
	const require = (ok: boolean, message: string) => {
		if (!ok) throw new Error(message)
	}
	try {
		if (!reuse) {
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => {
					socket.destroy()
					reject(new Error('AH-Net connect timeout'))
				}, 3000)
				socket.once('connect', () => {
					clearTimeout(timer)
					resolve()
				})
				socket.once('error', (err) => {
					clearTimeout(timer)
					reject(err)
				})
				socket.connect(port, host)
			})
			socket.setNoDelay(true)
			onStage(`TCP connected (${describeSocket()})`)
			setStage('transport handshake')
			const preamble = Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([0xe7])])
			// Await the write callback before waiting for the reply, matching the
			// standalone client's sendall/recv sequencing. No automatic retry.
			await new Promise<void>((resolve, reject) => {
				socket.write(preamble, (err?: Error | null) => (err ? reject(err) : resolve()))
			})
			onStage(`Transport preamble sent (${preamble.toString('hex').toUpperCase()}; ${describeSocket()})`)
			let r = await exact(8)
			onStage(`Transport reply received (${r.toString('hex').toUpperCase()})`)
			require(r.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) && r[7] === 0xe7, 'Handshake mismatch')
			setStage('first registration')
			onStage(`REGISTRATION TX: ${FIRST.toString('hex').toUpperCase()} (${FIRST.length} bytes); ${describeSocket()}`)
			await new Promise<void>((resolve, reject) =>
				socket.write(FIRST, (err?: Error | null) => (err ? reject(err) : resolve())),
			)
			r = await exact(14)
			onStage(
				`DEV10 REGISTRATION FRAME: received=${r.toString('hex').toUpperCase()} remainingBuffered=${buffer.length} receivedBytes=${snapshotBytesReceived} chunks=${snapshotChunksReceived}`,
			)
			onStage(
				`First registration reply received (${r.toString('hex').toUpperCase()}); expected=${FIRST_REPLY.toString('hex').toUpperCase()}`,
			)
			// Require the complete observed assignment, not a hardcoded tag list.
			const knownAssignment =
				r.length === FIRST_REPLY.length &&
				r[0] === 0xf0 &&
				r[1] === 0 &&
				validReplyTag(r[2]) &&
				r.subarray(3).equals(FIRST_REPLY.subarray(3))
			if (!knownAssignment) {
				onStage(
					`REGISTRATION REJECTED: invalid assignment shape; reply=${r.toString('hex').toUpperCase()}; ${describeSocket()}`,
				)
				throw new Error('First registration mismatch: invalid assignment shape')
			}
			sessionTag = r[2]
			onStage(
				`DEV121 REGISTRATION TAG accepted=0x${sessionTag.toString(16).padStart(2, '0').toUpperCase()}; exact assignment verified; subsequent responses must match tag`,
			)
			setStage('stagebox identification')
			socket.write(SECOND)
			r = await identificationFrame()
			onStage(
				`Stagebox identification reply received (${r.toString('hex').toUpperCase()}); expected sessionTag=${sessionTag.toString(16)}; contains GLDStagebox=${r.includes(Buffer.from('GLDStagebox'))}`,
			)
			require(r.length >= 12 &&
				r.readUInt16BE(9) === r.length - 12 &&
				r[r.length - 1] === 0xf7 &&
				r[0] === 0xf0 &&
				r[1] === 0 &&
				r[2] === sessionTag &&
				r.subarray(3, 7).equals(Buffer.from('0A5D0002', 'hex')) &&
				r.includes(Buffer.from('GLDStagebox')), 'Stagebox identification mismatch')
			setStage('surface registration')
			socket.write(SURFACE)
			r = await exact(14)
			onStage(`Surface registration reply received (${r.toString('hex').toUpperCase()})`)
			require(r.length === 14 &&
				r[0] === 0xf0 &&
				r[1] === 0 &&
				r[2] === sessionTag &&
				r.subarray(3, 11).equals(Buffer.from('0A5D000000020002', 'hex')) &&
				r[13] === 0xf7, 'Surface assignment mismatch')
			const sid = r.subarray(11, 13)
			surfaceId = Buffer.from(sid)
			onStage(`Surface ID assigned (${sid.toString('hex').toUpperCase()})`)
			const identity = Buffer.from(`${host}/iGL Surface Identification\0`, 'ascii')
			const identitySize = Buffer.alloc(2)
			identitySize.writeUInt16BE(identity.length)
			const fourth = Buffer.concat([
				Buffer.from('F00001', 'hex'),
				sid,
				Buffer.from('0A5D0100', 'hex'),
				identitySize,
				identity,
				Buffer.from([0xf7]),
			])
			setStage('surface identification')
			socket.write(fourth)
			r = await identificationFrame()
			onStage(
				`Surface identification reply received (${r.toString('hex').toUpperCase()}); assigned surface ID=${sid.toString('hex').toUpperCase()}; contains GLD80Surface=${r.includes(Buffer.from('GLD80Surface'))}`,
			)
			require(r.length >= 12 &&
				r.readUInt16BE(9) === r.length - 12 &&
				r[r.length - 1] === 0xf7 &&
				r[0] === 0xf0 &&
				r[1] === 0 &&
				r[2] === sessionTag &&
				r.subarray(3, 5).equals(Buffer.from('0A5D', 'hex')) &&
				r.subarray(5, 7).equals(sid) &&
				r.includes(Buffer.from('GLD80Surface')), 'Surface identification mismatch')
			activeSession = { host, socket, buffer, ended: false, lastUsed: Date.now() }
		} else {
			onStage('SESSION REUSED: existing registered AH-Net connection; no new registration')
		}
		onStage(
			`RC6 SNAPSHOT START: reused=${reuse} buffered=${buffer.length} bytesRead=${socket.bytesRead} bytesWritten=${socket.bytesWritten}`,
		)
		for (const channel of channels) {
			setStage(`CH${channel} readback`)
			if (channel === channels[0])
				onStage(
					`RC6 FIRST READ TX: channel=${channel} request=${makeReadRequest(channel).toString('hex').toUpperCase()} buffered=${buffer.length}`,
				)
			await new Promise<void>((resolve, reject) =>
				socket.write(probe ? makeCandidateReadRequest(channel - 1) : makeReadRequest(channel), (err?: Error | null) =>
					err ? reject(err) : resolve(),
				),
			)
			// Dev36: a 0x16 ID followed by 00 01 01 is NOT the verified
			// 00 02 <two-byte fader value> shape. Report it as a distinct
			// protocol response instead of silently treating it as a timeout.
			if (probe)
				onStage(
					`DEV36 PROTOCOL: candidate 0x${(channel - 1).toString(16).toUpperCase()} sent; awaiting verified 14-byte position frame`,
				)
			const rawFrame = await receive(
				(b) => {
					for (const base of [faderPrefix(sessionTag)]) {
						const prefix = Buffer.concat([base, Buffer.from([channel - 1, 0, 2])])
						const idx = b.indexOf(prefix)
						if (idx >= 0 && b.length >= idx + 14) {
							const frame = b.subarray(idx, idx + 14)
							if (decodeReadResponse(frame, channel, sessionTag) !== undefined)
								return { length: idx + 14, value: frame }
						}
					}
					if (probe) {
						const id = channel - 1
						for (const base of [faderPrefix(sessionTag)]) {
							const prefix = Buffer.concat([base, Buffer.from([id, 0, 1, 1, 0xf7])])
							const at = b.indexOf(prefix)
							if (at >= 0) {
								onStage(
									`DEV36 PROTOCOL: candidate 0x${id.toString(16).toUpperCase()} returned 12-byte 00-01-01 frame (not fader data)`,
								)
								throw new Error(`Candidate 0x${id.toString(16).toUpperCase()} returned non-fader response 00-01-01`)
							}
						}
					}
					// Drop unmatched bytes but preserve a possible partial prefix.
					if (b.length > 128) return { length: b.length - 13 }
					return undefined
				},
				probe ? 900 : 5000,
			)
			const raw = decodeReadResponse(rawFrame, channel, sessionTag)
			if (raw === undefined) throw new Error(`Invalid response for CH${channel}`)
			onValue(channel, raw)
			await new Promise<void>((resolve) => setTimeout(resolve, 35))
		}
		// Dev63: the captured GLD Editor state read targets the fixed iGL Surface
		// OBJECT 0x0049, NOT the dynamically assigned surface-registration ID.
		// The same fixed object is already used by our verified input fader reads.
		// The captured one-byte state reply is 13 bytes, not 12:
		// F0 00 01 00 49 00 49 16 B4 00 01 [00|01] F7.
		// The associated input channel remains unverified: observation only.
		if (onMuteProbe && !probe) {
			const param = 0x16b4
			const request = Buffer.from('F00001004900010006000A0000004916B416B40001F7', 'hex')
			setStage('DEV63 state read 0x16B4 on fixed object 0x0049')
			onStage(`DEV63 STATE READ TX: ${request.toString('hex').toUpperCase()}`)
			await new Promise<void>((resolve, reject) =>
				socket.write(request, (err?: Error | null) => (err ? reject(err) : resolve())),
			)
			try {
				const frame = await receive((b) => {
					for (const type of [sessionTag]) {
						const prefix = Buffer.from([0xf0, 0, type, 0, 0x49, 0, 0x49, 0x16, 0xb4, 0, 1])
						const idx = b.indexOf(prefix)
						if (idx >= 0 && b.length >= idx + 13) {
							const candidate = b.subarray(idx, idx + 13)
							if (candidate[12] === 0xf7 && (candidate[11] === 0 || candidate[11] === 1))
								return { length: idx + 13, value: candidate }
						}
					}
					if (b.length > 128) return { length: b.length - 12 }
					return undefined
				}, 1800)
				onMuteProbe(param, frame[11])
				onStage(
					`DEV63 STATE READ OK: object=0x0049 parameter=0x16B4 value=${frame[11]} (channel association UNKNOWN; no mute feedback changed)`,
				)
			} catch (error) {
				onStage(
					`DEV63 state read unavailable: ${error instanceof Error ? error.message : String(error)}; mute feedback unchanged`,
				)
			}
		}
		// Dev64: read-only DCA Levels and Mutes object probe. These three
		// exact request frames were observed in the user's controlled GLD Editor
		// capture. A 22-byte payload is expected, but its per-DCA mapping is NOT
		// verified; never populate DCA fader/mute caches from these raw bytes.
		if (onDcaState && !probe) {
			for (const param of [0x1000, 0x1001, 0x1002, 0x1003, 0x1004, 0x1005, 0x1006, 0x1007]) {
				const hi = param >> 8,
					lo = param & 255
				const request = Buffer.from([0xf0, 0, 1, 0, 0x48, 0, 1, 0, 6, 0, 10, 0, 0, 0, 0x48, hi, lo, hi, lo, 0, 1, 0xf7])
				setStage(`DEV65 DCA object read-only 0x${param.toString(16)}`)
				onStage(`DEV65 DCA READ TX object=0x0048 parameter=0x${param.toString(16).toUpperCase()}`)
				try {
					await new Promise<void>((resolve, reject) =>
						socket.write(request, (err?: Error | null) => (err ? reject(err) : resolve())),
					)
					const frame = await receive((b) => {
						for (const type of [sessionTag]) {
							const prefix = Buffer.from([0xf0, 0, type, 0, 0x48, 0, 0x48, hi, lo, 0, 0x16])
							const idx = b.indexOf(prefix)
							if (idx >= 0 && b.length >= idx + 34) {
								const candidate = b.subarray(idx, idx + 34)
								if (candidate[33] === 0xf7) return { length: idx + 34, value: candidate }
							}
						}
						if (b.length > 512) return { length: b.length - 33 }
						return undefined
					}, 1100)
					const payload = Buffer.from(frame.subarray(11, 33))
					onDcaState(param, payload)
					onStage(
						`DEV65 DCA READ OK parameter=0x${param.toString(16).toUpperCase()} bytes=22 payload=${payload.toString('hex').toUpperCase()} (unmapped, no DCA cache promotion)`,
					)
				} catch (error) {
					onStage(
						`DEV65 DCA READ unavailable parameter=0x${param.toString(16).toUpperCase()}: ${error instanceof Error ? error.message : String(error)}`,
					)
				}
			}
		}
		// Dev38: request both output parameters on the SAME registered AH-Net
		// session as the working input snapshot. Never write fader values.
		if (onMixValue && !probe) {
			if (!surfaceId) throw new Error('No surface ID for output readback')
			for (const parameter of [0x1285, 0x128a] as const) {
				setStage(`DEV38 output readback 0x${parameter.toString(16)}`)
				const request = makeMixReadRequest(parameter, surfaceId)
				onStage(
					`DEV39 OUTPUT READ TX: parameter=0x${parameter.toString(16).toUpperCase()} request=${request.toString('hex').toUpperCase()}`,
				)
				const bytesBeforeForOutput = socket.bytesRead
				await new Promise<void>((resolve, reject) =>
					socket.write(request, (err?: Error | null) => (err ? reject(err) : resolve())),
				)
				// Dev39: optional output reads must never fail the verified 48-input snapshot.
				// The editor capture proves these parameter IDs, but does not prove
				// that this registration mode supports reading them.
				try {
					const rawFrame = await receive((b) => {
						const prefix = Buffer.concat([
							Buffer.from([0xf0, 0, sessionTag]),
							surfaceId!,
							surfaceId!,
							Buffer.from([(parameter >> 8) & 255, parameter & 255, 0, 2]),
						])
						const idx = b.indexOf(prefix)
						if (idx >= 0 && b.length >= idx + 14) {
							const frame = b.subarray(idx, idx + 14)
							if (frame[13] === 0xf7) return { length: idx + 14, value: frame }
						}
						if (b.length > 128) return { length: b.length - 13 }
						return undefined
					}, 1200)
					const raw = rawFrame.readUInt16BE(11)
					onStage(
						`DEV39 OUTPUT READ RX: parameter=0x${parameter.toString(16).toUpperCase()} raw=0x${raw.toString(16).padStart(4, '0').toUpperCase()}`,
					)
					onMixValue(parameter, raw)
				} catch (error) {
					onStage(
						`DEV39 OUTPUT UNAVAILABLE: parameter=0x${parameter.toString(16).toUpperCase()} newBytes=${socket.bytesRead - bytesBeforeForOutput} buffered=${buffer.length} reason=${error instanceof Error ? error.message : String(error)}; input snapshot retained; output cache unchanged`,
					)
				}
				await new Promise<void>((resolve) => setTimeout(resolve, 35))
			}
		}
		if (calibration) {
			// Diagnostic only. A matched channel frame is not necessarily a reply to
			// the most recent request: the GLD may stream unsolicited updates.
			const ch = calibration.channel
			const duration = Math.min(20000, Math.max(1000, calibration.durationMs))
			const interval = Math.max(250, calibration.intervalMs)
			const deadline = Date.now() + duration
			const prefix = Buffer.concat([faderPrefix(sessionTag), Buffer.from([ch - 1, 0, 2])])
			let sample = 0
			let totalFrames = 0
			let totalDiscarded = 0
			// Remove only complete, validated CH38 frames; keep partial TCP frames.
			const drain = (): { count: number; latest?: number } => {
				let count = 0
				let latest: number | undefined
				while (true) {
					const idx = buffer.indexOf(prefix)
					if (idx < 0) {
						if (buffer.length > 13) {
							totalDiscarded += buffer.length - 13
							buffer = buffer.subarray(buffer.length - 13)
						}
						break
					}
					if (idx > 0) {
						totalDiscarded += idx
						buffer = buffer.subarray(idx)
					}
					if (buffer.length < 14) break
					const frame = buffer.subarray(0, 14)
					const raw = decodeReadResponse(frame, ch, sessionTag)
					if (raw === undefined) {
						totalDiscarded++
						buffer = buffer.subarray(1)
						continue
					}
					latest = raw
					count++
					buffer = buffer.subarray(14)
				}
				totalFrames += count
				return { count, latest }
			}
			onStage(
				`CALIBRATION STREAM: CH${ch}, ${duration}ms; raw frames only; timing does NOT prove request-response correlation`,
			)
			while (Date.now() < deadline && sample < 80) {
				const before = drain()
				const sentAt = Date.now()
				const bytesBefore = socket.bytesRead
				socket.write(makeReadRequest(ch))
				// Wait for new traffic, then allow a short bounded collection window.
				const windowEnd = Math.min(deadline, sentAt + interval)
				let count = 0
				let latest: number | undefined
				while (Date.now() < windowEnd) {
					const got = drain()
					count += got.count
					if (got.latest !== undefined) latest = got.latest
					if (failure) throw failure
					if (ended) throw new Error('Connection closed during calibration')
					const left = windowEnd - Date.now()
					if (left <= 0) break
					await new Promise<void>((resolve) => {
						const timer = setTimeout(
							() => {
								wake = undefined
								resolve()
							},
							Math.min(50, left),
						)
						wake = () => {
							clearTimeout(timer)
							resolve()
						}
					})
				}
				const tail = drain()
				count += tail.count
				if (tail.latest !== undefined) latest = tail.latest
				onStage(
					`CALIBRATION WINDOW sample=${++sample} preexistingFrames=${before.count} newFrames=${count} latestRaw=${latest === undefined ? 'NONE' : '0x' + latest.toString(16).padStart(4, '0').toUpperCase()} bytesNew=${socket.bytesRead - bytesBefore} buffered=${buffer.length} elapsedMs=${Date.now() - sentAt} (NOT YET CALIBRATED)`,
				)
				// Deliberately do not call onValue: these readings have not been
				// proven fresh or mapped to a physical fader position.
			}
			onStage(
				`CALIBRATION STREAM completed: ${sample} windows, ${totalFrames} valid frames, ${totalDiscarded} unmatched bytes; no fader writes; no cache updates`,
			)
		}
		// Dev11: observe the read-only socket before teardown; no protocol writes.
		onStage(
			`DEV11 LIFECYCLE: read-complete buffered=${buffer.length} lastRxAgeMs=${lastRxAt ? Date.now() - lastRxAt : -1} ${describeSocket()}`,
		)
		await new Promise<void>((resolve) => setTimeout(resolve, 350))
		onStage(
			`DEV11 LIFECYCLE: pre-close buffered=${buffer.length} ended=${ended} failure=${failure?.message ?? 'none'} lastRxAgeMs=${lastRxAt ? Date.now() - lastRxAt : -1} ${describeSocket()}`,
		)
		onStage(
			`RC6 SNAPSHOT COMPLETE: reused=${reuse} bytesReceived=${snapshotBytesReceived} chunks=${snapshotChunksReceived} buffered=${buffer.length}`,
		)
		setStage('completed')
		activeSession = { host, socket, buffer, ended: false, lastUsed: Date.now() }
	} catch (error) {
		onStage(
			`RC6 SNAPSHOT FAILURE: reused=${reuse} stage=${stage} bytesReceived=${snapshotBytesReceived} chunks=${snapshotChunksReceived} buffered=${buffer.length} bufferPrefix=${buffer.subarray(0, 48).toString('hex').toUpperCase()} socketDestroyed=${socket.destroyed}`,
		)
		throw new Error(`AH-Net ${stage}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
	} finally {
		if (stage !== 'completed' || failure || ended || socket.destroyed) {
			onStage(
				`DEV8 SESSION END id=${attemptId} result=failure stage=${stage} durationMs=${Date.now() - sessionStartedAt} bytesRead=${socket.bytesRead} bytesWritten=${socket.bytesWritten}`,
			)
			onStage(`SESSION DIAGNOSTIC: closing failed session; stage=${stage}`)
			socket.destroy()
			if (activeSession?.socket === socket) activeSession = undefined
		} else {
			// Dev 7: one snapshot per registration. No persistent readback reuse.
			onStage(
				`DEV8 SESSION END id=${attemptId} result=success durationMs=${Date.now() - sessionStartedAt} bytesRead=${socket.bytesRead} bytesWritten=${socket.bytesWritten}`,
			)
			onStage('DEV7 SESSION: snapshot complete; closing fresh session')
			onStage(`DEV11 LIFECYCLE: TCP FIN sent; wait up to 800ms for peer close; ${describeSocket()}`)
			socket.end()
			if (!ended && !socket.destroyed) {
				await new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, 800)
					socket.once('close', () => {
						clearTimeout(timer)
						resolve()
					})
				})
			}
			onStage(
				`DEV11 LIFECYCLE: post-FIN ended=${ended} destroyed=${socket.destroyed} buffered=${buffer.length} ${describeSocket()}`,
			)
			if (!socket.destroyed) socket.destroy()
			if (activeSession?.socket === socket) activeSession = undefined
		}
		wake = undefined
	}
}

/** DEV122 diagnostic: explicit captured parameter reads only. Independent
 * sessions with length-delimited frames and dynamically assigned reply tags. */
export async function readStripObject(
	host: string,
	name: string,
	fields: readonly { parameter: number; width: 1 | 2 }[],
	log: (m: string) => void,
	port = PORT,
): Promise<Map<number, number>> {
	// Limit this reader to scene-mapped object/parameter pairs, never arbitrary commands.
	const allowed = (p: number, w: number) =>
		name === 'DCA Levels and Mutes'
			? w === 2
				? p >= 0x1000 && p <= 0x100f
				: p >= 0x1010 && p <= 0x101f
			: name === 'Mix Mixer'
				? [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 13, 14, 16].includes(p - (w === 2 ? 0x1280 : 0x12a8))
				: /^FX Send Mixer 0[1-4]$/.test(name)
					? [0, 1].includes(p - (w === 2 ? 0x1000 : 0x1002))
					: /^FX Return Mixer 0[1-4]$/.test(name)
						? p >= (w === 2 ? 0x1080 : 0x108c) && p <= (w === 2 ? 0x1083 : 0x108f)
						: false
	if (
		!fields.length ||
		fields.length > 32 ||
		fields.some((f) => ![1, 2].includes(f.width) || !allowed(f.parameter, f.width))
	)
		throw new Error('Unsupported strip read target')
	const sock = legacyAhnetDisabled() as net.Socket
	let buf = Buffer.alloc(0),
		wake: (() => void) | undefined,
		fault: Error | undefined,
		closed = false
	const signal = () => {
		const w = wake
		wake = undefined
		w?.()
	}
	sock.on('data', (chunk: Buffer) => {
		buf = Buffer.concat([buf, chunk])
		if (buf.length > 16384) {
			fault = new Error('Strip buffer limit')
			sock.destroy()
		}
		signal()
	})
	sock.on('error', (e) => {
		fault = e
		signal()
	})
	sock.on('close', () => {
		closed = true
		signal()
	})
	const wait = async (deadline: number) => {
		if (fault) throw fault
		if (closed) throw new Error('Strip socket closed')
		const ms = deadline - Date.now()
		if (ms <= 0) throw new Error('Strip response timeout')
		await new Promise<void>((r) => {
			const t = setTimeout(() => {
				wake = undefined
				r()
			}, ms)
			wake = () => {
				clearTimeout(t)
				r()
			}
		})
	}
	const bytes = async (n: number, deadline: number) => {
		while (buf.length < n) await wait(deadline)
		const b = buf.subarray(0, n)
		buf = buf.subarray(n)
		return b
	}
	const frame = async (deadline: number) => {
		for (;;) {
			while (buf.length < 11) await wait(deadline)
			const at = buf.indexOf(Buffer.from('f000', 'hex'))
			if (at !== 0) {
				buf = buf.subarray(at < 0 ? buf.length - 1 : at)
				continue
			}
			const len = buf.readUInt16BE(9)
			if (len > 2048 || !validReplyTag(buf[2])) {
				buf = buf.subarray(1)
				continue
			}
			const b = await bytes(12 + len, deadline)
			if (b[b.length - 1] !== 0xf7) throw new Error('Strip frame terminator invalid')
			return b
		}
	}
	const result = new Map<number, number>()
	try {
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				sock.destroy()
				reject(new Error('Strip connect timeout'))
			}, 1500)
			sock.once('error', (e) => {
				clearTimeout(timer)
				reject(e)
			})
			sock.connect(port, host, () => {
				clearTimeout(timer)
				resolve()
			})
		})
		sock.write(Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([0xe7])]))
		const hello = await bytes(8, Date.now() + 1200)
		if (!hello.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) || hello[7] !== 0xe7)
			throw new Error('Strip transport rejected')
		const n = Buffer.from(name + '\0'),
			len = Buffer.alloc(2)
		len.writeUInt16BE(n.length)
		sock.write(Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, n, Buffer.from([0xf7])]))
		let sid: Buffer | undefined,
			tag = 0
		const deadline = Date.now() + 1500
		for (let i = 0; i < 12; i++) {
			const b = await frame(deadline)
			if (b.length === 14 && b.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))) {
				sid = Buffer.from(b.subarray(11, 13))
				tag = b[2]
				break
			}
		}
		if (!sid) throw new Error('Strip registration missing')
		log(`DEV122 OBJECT ${name} tag=0x${tag.toString(16)} sid=${sid.toString('hex')}`)
		let misses = 0
		for (const field of fields) {
			sock.write(makeMuteStateReadRequest(field.parameter, sid))
			let matched = false
			try {
				const until = Date.now() + 850
				for (let j = 0; j < 12; j++) {
					const b = await frame(until)
					if (
						b[2] !== tag ||
						!b.subarray(3, 5).equals(sid) ||
						!b.subarray(5, 7).equals(sid) ||
						b.readUInt16BE(7) !== field.parameter ||
						b.readUInt16BE(9) !== field.width
					)
						continue
					const raw = field.width === 2 ? b.readUInt16BE(11) : b[11]
					if (field.width === 1 && raw !== 0 && raw !== 1) break
					result.set(field.parameter, raw)
					matched = true
					break
				}
			} catch (e) {
				log(`DEV122 READ MISS ${name} ${field.parameter.toString(16)} ${String(e)}`)
			}
			misses = matched ? 0 : misses + 1
			if (misses >= 3) break
		}
		return result
	} finally {
		sock.destroy()
	}
}

export async function readProcessingObject(
	host: string,
	name: string,
	fields: readonly { parameter: number; width: number }[],
	log: (m: string) => void,
	port = PORT,
): Promise<Map<number, Buffer>> {
	// Limit this reader to scene-mapped object/parameter pairs, never arbitrary commands.
	if (!fields.length || fields.length > 32 || fields.some((f) => !processingReadAllowed(name, f.parameter, f.width)))
		throw new Error('Unsupported processing read target')
	const sock = legacyAhnetDisabled() as net.Socket
	let buf = Buffer.alloc(0),
		wake: (() => void) | undefined,
		fault: Error | undefined,
		closed = false
	const signal = () => {
		const w = wake
		wake = undefined
		w?.()
	}
	sock.on('data', (chunk: Buffer) => {
		buf = Buffer.concat([buf, chunk])
		if (buf.length > 16384) {
			fault = new Error('Processing buffer limit')
			sock.destroy()
		}
		signal()
	})
	sock.on('error', (e) => {
		fault = e
		signal()
	})
	sock.on('close', () => {
		closed = true
		signal()
	})
	const wait = async (deadline: number) => {
		if (fault) throw fault
		if (closed) throw new Error('Processing socket closed')
		const ms = deadline - Date.now()
		if (ms <= 0) throw new Error('Processing response timeout')
		await new Promise<void>((r) => {
			const t = setTimeout(() => {
				wake = undefined
				r()
			}, ms)
			wake = () => {
				clearTimeout(t)
				r()
			}
		})
	}
	const bytes = async (n: number, deadline: number) => {
		while (buf.length < n) await wait(deadline)
		const b = buf.subarray(0, n)
		buf = buf.subarray(n)
		return b
	}
	const frame = async (deadline: number) => {
		for (;;) {
			while (buf.length < 11) await wait(deadline)
			const at = buf.indexOf(Buffer.from('f000', 'hex'))
			if (at !== 0) {
				buf = buf.subarray(at < 0 ? buf.length - 1 : at)
				continue
			}
			const len = buf.readUInt16BE(9)
			if (len > 2048 || !validReplyTag(buf[2])) {
				buf = buf.subarray(1)
				continue
			}
			const b = await bytes(12 + len, deadline)
			if (b[b.length - 1] !== 0xf7) throw new Error('Processing frame terminator invalid')
			return b
		}
	}
	const result = new Map<number, Buffer>()
	let stage = 'connect'
	try {
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				sock.destroy()
				reject(new Error('Processing connect timeout'))
			}, 1500)
			sock.once('error', (e) => {
				clearTimeout(timer)
				reject(e)
			})
			sock.connect(port, host, () => {
				clearTimeout(timer)
				resolve()
			})
		})
		stage = 'transport hello'
		sock.write(Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([0xe7])]))
		const hello = await bytes(8, Date.now() + 1200)
		if (!hello.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) || hello[7] !== 0xe7)
			throw new Error('Processing transport rejected')
		stage = 'object registration'
		const n = Buffer.from(name + '\0'),
			len = Buffer.alloc(2)
		len.writeUInt16BE(n.length)
		sock.write(Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, n, Buffer.from([0xf7])]))
		let sid: Buffer | undefined,
			tag = 0
		const deadline = Date.now() + 1500
		for (let i = 0; i < 12; i++) {
			const b = await frame(deadline)
			if (b.length === 14 && b.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))) {
				sid = Buffer.from(b.subarray(11, 13))
				tag = b[2]
				break
			}
		}
		if (!sid) throw new Error('Processing registration missing')
		log(`DEV124 OBJECT ${name} tag=0x${tag.toString(16)} sid=${sid.toString('hex')}`)
		stage = 'parameter reads'
		let misses = 0
		for (const field of fields) {
			sock.write(makeMuteStateReadRequest(field.parameter, sid))
			let matched = false
			try {
				const until = Date.now() + 850
				for (let j = 0; j < 12; j++) {
					const b = await frame(until)
					if (
						b[2] !== tag ||
						!b.subarray(3, 5).equals(sid) ||
						!b.subarray(5, 7).equals(sid) ||
						b.readUInt16BE(7) !== field.parameter ||
						b.readUInt16BE(9) !== field.width
					) {
						log(
							`DEV124 UNMATCHED ${name} expected=${field.parameter.toString(16)}/${field.width} header=${b.subarray(0, 11).toString('hex')}`,
						)
						continue
					}
					const raw = Buffer.from(b.subarray(11, -1))
					result.set(field.parameter, raw)
					matched = true
					break
				}
			} catch (e) {
				log(`DEV124 READ MISS ${name} ${field.parameter.toString(16)} ${String(e)}`)
			}
			misses = matched ? 0 : misses + 1
			if (misses >= 3) break
		}
		return result
	} catch (e) {
		throw new Error(`${stage}: ${String(e)}`, { cause: e })
	} finally {
		sock.destroy()
	}
}

/** DEV125: one transport per audit, with independently registered objects. */
export function createProcessingSession(
	host: string,
	log: (m: string) => void,
	port = PORT,
	requestedWindow = 1,
	acknowledgeValues = false,
	identifyClient = false,
	nativeSubscriptions = false,
	routingEvidence = false,
): {
	readonly acknowledgements: number
	readonly connections: number
	readonly window: number
	readonly batches: number
	readonly fallback: boolean
	close(): void
	// DEV143 diagnostic only: consume frames while no read request is outstanding.
	// Registration alone may not subscribe to updates; never treat observations as authoritative.
	observeIdle(
		durationMs: number,
		valid: () => boolean,
		onFrame: (event: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => void,
	): Promise<number>
	// Diagnostic only: repeat an existing subscription, distinguishing an ACK from a value.
	probeRepeat(
		name: string,
		field: { parameter: number; width: number },
		valid: () => boolean,
		onFrame: (event: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => void,
	): Promise<{ acks: number; values: number }>
	// DEV149: flag-0000 subscriptions are event-only. Never wait for a value as an ACK.
	// Only registration requires a response. On registration failure the caller must not
	// attempt further registrations on this transport (a late reply could be ambiguous).
	subscribeNative(
		name: string,
		field: { parameter: number; width: number },
		onFrame: (event: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => void,
	): Promise<void>
	// DEV151: final captured Show Manager registration and two read-only subscriptions.
	// No name or show contents are retained, and no commands to load/save shows are sent.
	subscribeShowManager(
		onFrame: (event: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => void,
	): Promise<void>
	// DEV151: sequential registration (anonymous replies), cross-object bounded reads.
	// Any incomplete group throws; caller must discard this entire snapshot and retry
	// on a fresh transport with the known-good reader. Never use this for native probes.
	readMany(
		objects: readonly { name: string; fields: readonly { parameter: number; width: number }[] }[],
		valid: () => boolean,
		progress: (done: number, total: number) => void,
	): Promise<{
		values: Map<string, Map<number, Buffer<ArrayBufferLike>>>
		attempts: number
		retries: number
		incomplete: number
		halted: boolean
	}>
	read(
		name: string,
		fields: readonly { parameter: number; width: number }[],
		onFrame?: (event: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => void,
	): Promise<Map<number, Buffer>>
} {
	if (nativeSubscriptions && !identifyClient) throw new Error('Native subscriptions require identified session')
	if (!Number.isInteger(requestedWindow) || requestedWindow < 1 || requestedWindow > 8)
		throw new Error('Invalid processing window')
	// DEV148: opt-in capture-derived streaming fields, never part of the Store read plan.
	const nativeField = (name: string, parameter: number, width: number) =>
		nativeSubscriptions &&
		parameter === 0x1000 &&
		((name === 'AutoMicMixer' && width === 192) ||
			(/^Parametric EQ, Input Channel (38|40)$/.test(name) && width === 30))
	const allowed = (name: string, parameter: number, width: number) =>
		fullSnapshotReadAllowed(name, parameter, width) ||
		nativeField(name, parameter, width) ||
		(routingEvidence && routingEvidenceReadAllowed(name, parameter, width))
	let window = requestedWindow,
		batches = 0,
		fallback = false,
		acknowledgements = 0
	let current: ReturnType<typeof openTransport> | undefined,
		connections = 0,
		stopped = false
	function openTransport() {
		const sock = legacyAhnetDisabled() as net.Socket
		let buf = Buffer.alloc(0),
			wake: (() => void) | undefined,
			fault: Error | undefined,
			closed = false
		const signal = () => {
			const w = wake
			wake = undefined
			w?.()
		}
		sock.on('data', (chunk: Buffer) => {
			buf = Buffer.concat([buf, chunk])
			if (buf.length > 65536) {
				fault = new Error('Processing buffer limit')
				sock.destroy()
			}
			signal()
		})
		const openedAt = Date.now()
		let localClose = false
		sock.on('error', (e) => {
			fault = e
			if (acknowledgeValues) log(`DEV146 SOCKET ERROR ${String(e)}`)
			signal()
		})
		sock.on('end', () => {
			if (acknowledgeValues) log(`DEV146 SOCKET PEER FIN elapsedMs=${Date.now() - openedAt}`)
		})
		sock.on('close', (hadError) => {
			closed = true
			if (acknowledgeValues)
				log(`DEV146 SOCKET CLOSE local=${localClose} hadError=${hadError} elapsedMs=${Date.now() - openedAt}`)
			signal()
		})
		const wait = async (deadline: number) => {
			if (fault) throw fault
			if (closed) throw new Error('Processing socket closed')
			const ms = deadline - Date.now()
			if (ms <= 0) throw new Error('Processing response timeout')
			await new Promise<void>((r) => {
				const t = setTimeout(() => {
					wake = undefined
					r()
				}, ms)
				wake = () => {
					clearTimeout(t)
					r()
				}
			})
		}
		const bytes = async (n: number, deadline: number) => {
			while (buf.length < n) await wait(deadline)
			const b = buf.subarray(0, n)
			buf = buf.subarray(n)
			return b
		}
		const rawFrame = async (deadline: number) => {
			for (;;) {
				while (buf.length < 11) await wait(deadline)
				const at = buf.indexOf(Buffer.from('f000', 'hex'))
				if (at !== 0) {
					buf = buf.subarray(at < 0 ? buf.length - 1 : at)
					continue
				}
				const len = buf.readUInt16BE(9)
				if (len > 2048 || !validReplyTag(buf[2])) {
					buf = buf.subarray(1)
					continue
				}
				const b = await bytes(12 + len, deadline)
				if (b[b.length - 1] !== 0xf7) throw new Error('Processing frame terminator invalid')
				return b
			}
		}
		const registered = new Map<string, { sid: Buffer; tag: number }>()
		let transportTag: number | undefined
		const frame = async (deadline: number) => {
			const b = await rawFrame(deadline)
			if (acknowledgeValues && !nativeSubscriptions) {
				const parameter = b.readUInt16BE(7),
					width = b.readUInt16BE(9)
				// Captured Editor value acknowledgement: client tag 01, reverse object IDs, opcode 0008, zero payload.
				// Only acknowledge known registered, allowlisted value frames; never ACK ACKs or registration replies.
				if (
					width > 0 &&
					[...registered].some(
						([name, o]) =>
							b[2] === o.tag &&
							b.subarray(3, 5).equals(o.sid) &&
							b.subarray(5, 7).equals(o.sid) &&
							allowed(name, parameter, width) &&
							!nativeField(name, parameter, width),
					)
				) {
					const ack = Buffer.concat([
						Buffer.from('f00001', 'hex'),
						b.subarray(5, 7),
						b.subarray(3, 5),
						Buffer.from('00080000f7', 'hex'),
					])
					sock.write(ack)
					acknowledgements++
				}
			}
			return b
		}
		const ready = (async () => {
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => {
					sock.destroy()
					reject(new Error('Processing connect timeout'))
				}, 1500)
				sock.once('error', (e) => {
					clearTimeout(timer)
					reject(e)
				})
				sock.connect(port, host, () => {
					sock.setNoDelay(true)
					clearTimeout(timer)
					resolve()
				})
			})
			sock.write(Buffer.concat([Buffer.from('E000040103', 'hex'), randomBytes(2), Buffer.from([0xe7])]))
			const hello = await bytes(8, Date.now() + 1500)
			if (!hello.subarray(0, 5).equals(Buffer.from('E000040203', 'hex')) || hello[7] !== 0xe7)
				throw new Error('Processing transport rejected')
			if (identifyClient) {
				// DEV147 experiment: captured Editor Connection Manager registration and session label.
				// Session control only; no mixer parameter writes, patch changes or scene commands.
				const manager = Buffer.from('0a5f', 'hex'),
					name = Buffer.from('Editor Connection Manager\0', 'ascii')
				const pack = (a: Buffer, b: Buffer, op: number, payload: Buffer) => {
					const header = Buffer.alloc(11)
					header.set([0xf0, 0, 1])
					a.copy(header, 3)
					b.copy(header, 5)
					header.writeUInt16BE(op, 7)
					header.writeUInt16BE(payload.length, 9)
					return Buffer.concat([header, payload, Buffer.from([0xf7])])
				}
				if (nativeSubscriptions) {
					// Exact identification requests seen in the new capture, substituting the configured host.
					// Skip Patch Manager session commands: one captured command uses a write-like opcode.
					const identity = Buffer.from('0a5d', 'hex')
					for (const label of ['DR Box Identification', 'iGL Surface Identification']) {
						sock.write(pack(Buffer.alloc(2), identity, 4, Buffer.from(label + '\0', 'ascii')))
						const assigned = await rawFrame(Date.now() + 1800)
						if (
							assigned.length !== 14 ||
							!assigned.subarray(3, 11).equals(Buffer.from('0a5d000000020002', 'hex')) ||
							(transportTag !== undefined && assigned[2] !== transportTag)
						)
							throw new Error('DEV148 identity registration rejected ' + label)
						transportTag = assigned[2]
						const id = Buffer.from(assigned.subarray(11, 13))
						sock.write(pack(id, identity, 0x0100, Buffer.from(host + '/' + label + '\0', 'ascii')))
						const response = await rawFrame(Date.now() + 1800)
						if (
							response[2] !== transportTag ||
							!response.subarray(3, 7).equals(Buffer.concat([identity, id])) ||
							response.readUInt16BE(7) !== 2 ||
							response.readUInt16BE(9) < 1
						)
							throw new Error('DEV148 identity response rejected ' + label)
						log(`DEV148 IDENTITY OK ${label}`)
					}
					const profile = Buffer.from('0a5e', 'hex')
					sock.write(
						pack(Buffer.alloc(2), Buffer.from('0001', 'hex'), 4, Buffer.from('User Profile Manager\0', 'ascii')),
					)
					const assigned = await rawFrame(Date.now() + 1800)
					if (
						assigned.length !== 14 ||
						assigned[2] !== transportTag ||
						!assigned.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))
					)
						throw new Error('DEV148 profile registration rejected')
					const id = Buffer.from(assigned.subarray(11, 13))
					sock.write(
						pack(
							id,
							Buffer.from('0001', 'hex'),
							6,
							Buffer.from('0000' + profile.toString('hex') + '100010000001', 'hex'),
						),
					)
					const deadline = Date.now() + 1800
					let gotProfile = false
					for (let i = 0; i < 8; i++) {
						const response = await rawFrame(deadline)
						if (
							response[2] === transportTag &&
							response.subarray(3, 7).equals(Buffer.concat([profile, id])) &&
							response.readUInt16BE(7) === 0x1000 &&
							response.readUInt16BE(9) === 54
						) {
							gotProfile = true
							break
						}
					}
					if (!gotProfile) throw new Error('DEV148 profile response missing')
					// Captured unsubscribe. Never log or cache the profile payload.
					sock.write(pack(id, profile, 9, Buffer.alloc(0)))
					log('DEV148 PROFILE READ OK; payload discarded')
				}
				sock.write(pack(Buffer.alloc(2), manager, 4, name))
				const assigned = await rawFrame(Date.now() + 1800)
				if (
					assigned.length !== 14 ||
					!assigned.subarray(3, 11).equals(Buffer.from('0a5f000000020002', 'hex')) ||
					(transportTag !== undefined && assigned[2] !== transportTag)
				)
					throw new Error('DEV147 manager registration rejected: ' + assigned.subarray(0, 14).toString('hex'))
				const sid = Buffer.from(assigned.subarray(11, 13)),
					tag = assigned[2]
				transportTag = tag
				log(`DEV147 MANAGER REGISTERED tag=0x${tag.toString(16)} sid=${sid.toString('hex')}`)
				sock.write(pack(sid, manager, 0x0101, Buffer.alloc(0)))
				sock.write(pack(sid, manager, 0x0100, Buffer.from('Companion GLD Diagnostic\0', 'ascii')))
				const response = await rawFrame(Date.now() + 1800)
				if (
					response[2] !== tag ||
					!response.subarray(3, 7).equals(Buffer.concat([manager, sid])) ||
					response.readUInt16BE(7) !== 2 ||
					response.readUInt16BE(9) !== 0
				)
					throw new Error(
						'DEV147 manager initialization response mismatch: ' + response.subarray(0, 32).toString('hex'),
					)
				log('DEV147 MANAGER INITIALIZATION REPLY OK; session-control only')
			}
		})()
		return {
			sock,
			ready,
			registered,
			frame,
			close: () => {
				localClose = true
				sock.destroy()
			},
			tag: () => transportTag,
			setTag: (v: number) => {
				transportTag = v
			},
		}
	}
	// DEV150: captured Editor sends opcode 0008 directly after subscriptions, not after values.
	// This behavior is confined to the native diagnostic; production transport is unchanged.
	const pairedRequest = (request: Buffer, sid: Buffer, pair: boolean) => {
		if (!nativeSubscriptions || !pair) return request
		const control = Buffer.concat([Buffer.from('f00001', 'hex'), sid, sid, Buffer.from('00080000f7', 'hex')])
		acknowledgements++
		return Buffer.concat([request, control])
	}
	const reset = () => {
		current?.close()
		current = undefined
	}
	let busy = false
	type Event = { name?: string; parameter: number; width: number; raw: Buffer; header: string }
	const eventFor = (t: ReturnType<typeof openTransport>, b: Buffer): Event => {
		const parameter = b.readUInt16BE(7),
			width = b.readUInt16BE(9)
		let name: string | undefined
		for (const [n, o] of t.registered)
			if (
				b[2] === o.tag &&
				b.subarray(3, 5).equals(o.sid) &&
				b.subarray(5, 7).equals(o.sid) &&
				((parameter === 8 && width === 0) || allowed(n, parameter, width))
			) {
				name = n
				break
			}
		return { name, parameter, width, raw: Buffer.from(b.subarray(11, -1)), header: b.subarray(0, 11).toString('hex') }
	}
	return {
		get acknowledgements() {
			return acknowledgements
		},
		get connections() {
			return connections
		},
		get window() {
			return window
		},
		get batches() {
			return batches
		},
		get fallback() {
			return fallback
		},
		close() {
			stopped = true
			reset()
		},
		// DEV143 diagnostic only: consume frames while no read request is outstanding.
		// Registration alone may not subscribe to updates; never treat observations as authoritative.
		async observeIdle(
			durationMs: number,
			valid: () => boolean,
			onFrame: (event: { name?: string; parameter: number; width: number; raw: Buffer; header: string }) => void,
		) {
			if (stopped || busy || !current || !Number.isFinite(durationMs) || durationMs < 1 || durationMs > 60000)
				throw new Error('Idle observation unavailable')
			busy = true
			const t = current,
				until = Date.now() + durationMs
			let frames = 0
			try {
				await t.ready
				while (Date.now() < until) {
					if (!valid() || stopped) throw new Error('Idle observation cancelled')
					let b: Buffer
					try {
						b = await t.frame(Math.min(until, Date.now() + 250))
					} catch (e) {
						if (String(e).includes('Processing response timeout')) continue
						throw e
					}
					if (!valid() || stopped) throw new Error('Idle observation cancelled')
					if (++frames > 10000) throw new Error('Idle frame budget exceeded')
					const parameter = b.readUInt16BE(7),
						width = b.readUInt16BE(9)
					let name: string | undefined
					for (const [n, o] of t.registered) {
						if (
							b[2] === o.tag &&
							b.subarray(3, 5).equals(o.sid) &&
							b.subarray(5, 7).equals(o.sid) &&
							allowed(n, parameter, width)
						) {
							name = n
							break
						}
					}
					onFrame({
						name,
						parameter,
						width,
						raw: Buffer.from(b.subarray(11, -1)),
						header: b.subarray(0, 11).toString('hex'),
					})
				}
				return frames
			} catch (e) {
				reset()
				throw e
			} finally {
				busy = false
			}
		},
		// Diagnostic only: repeat an existing subscription, distinguishing an ACK from a value.
		async probeRepeat(
			name: string,
			field: { parameter: number; width: number },
			valid: () => boolean,
			onFrame: (event: Event) => void,
		) {
			if (stopped || busy || !current || !allowed(name, field.parameter, field.width))
				throw new Error('Repeat unavailable')
			const t = current,
				object = t.registered.get(name)
			if (!object) throw new Error('Repeat requires registration')
			busy = true
			let acks = 0,
				values = 0
			const until = Date.now() + 500
			try {
				await t.ready
				t.sock.write(makeMuteStateReadRequest(field.parameter, object.sid))
				while (Date.now() < until) {
					if (!valid() || stopped) throw new Error('Repeat cancelled')
					let b: Buffer
					try {
						b = await t.frame(until)
					} catch (e) {
						if (String(e).includes('Processing response timeout')) break
						throw e
					}
					const event = eventFor(t, b)
					if (event.name === name && event.parameter === 8 && event.width === 0) acks++
					else if (event.name === name && event.parameter === field.parameter && event.width === field.width) values++
					onFrame(event)
				}
				return { acks, values }
			} catch (e) {
				reset()
				throw e
			} finally {
				busy = false
			}
		},
		// DEV149: flag-0000 subscriptions are event-only. Never wait for a value as an ACK.
		// Only registration requires a response. On registration failure the caller must not
		// attempt further registrations on this transport (a late reply could be ambiguous).
		async subscribeNative(name: string, field: { parameter: number; width: number }, onFrame: (event: Event) => void) {
			if (stopped || busy || !current || !nativeField(name, field.parameter, field.width))
				throw new Error('Native subscription unavailable')
			busy = true
			const t = current
			try {
				await t.ready
				let object = t.registered.get(name)
				if (!object) {
					const n = Buffer.from(name + '\0'),
						len = Buffer.alloc(2)
					len.writeUInt16BE(n.length)
					t.sock.write(Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, n, Buffer.from([0xf7])]))
					const deadline = Date.now() + 1800
					for (let i = 0; i < 512; i++) {
						const b = await t.frame(deadline)
						onFrame(eventFor(t, b))
						if (
							b.length === 14 &&
							b.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex')) &&
							b[2] === t.tag()
						) {
							const sid = Buffer.from(b.subarray(11, 13))
							if ([...t.registered.values()].some((x) => x.sid.equals(sid)))
								throw new Error('Duplicate native object ID')
							object = { sid, tag: b[2] }
							t.registered.set(name, object)
							break
						}
					}
					if (!object) throw new Error('Native subscription registration missing')
				}
				const request = makeMuteStateReadRequest(field.parameter, object.sid)
				request.writeUInt16BE(0, request.length - 3)
				t.sock.write(pairedRequest(request, object.sid, name !== 'AutoMicMixer'))
				log(
					`DEV149 SUBSCRIPTION SENT ${name} parameter=0x${field.parameter.toString(16)} expectedWidth=${field.width} sid=${object.sid.toString('hex')} request=${request.toString('hex')}; no initial value required`,
				)
			} finally {
				busy = false
			}
		},
		// DEV151: final captured Show Manager registration and two read-only subscriptions.
		// No name or show contents are retained, and no commands to load/save shows are sent.
		async subscribeShowManager(onFrame: (event: Event) => void) {
			if (stopped || busy || !current || !nativeSubscriptions) throw new Error('Show Manager subscription unavailable')
			busy = true
			const t = current
			try {
				await t.ready
				const name = Buffer.from('Show Manager Net Object\0', 'ascii'),
					len = Buffer.alloc(2)
				len.writeUInt16BE(name.length)
				t.sock.write(Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, name, Buffer.from([0xf7])]))
				const deadline = Date.now() + 1800
				let sid: Buffer | undefined
				for (let i = 0; i < 512; i++) {
					const b = await t.frame(deadline)
					if (b.length === 14 && b[2] === t.tag() && b.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))) {
						sid = Buffer.from(b.subarray(11, 13))
						break
					}
					onFrame(eventFor(t, b))
				}
				if (!sid || [...t.registered.values()].some((o) => o.sid.equals(sid)))
					throw new Error('Show Manager registration missing or ambiguous')
				const request = (target: string, last: string) =>
					Buffer.concat([
						Buffer.from('f00001', 'hex'),
						sid,
						Buffer.from('00010006000a0000' + target + '1001' + last + '0001f7', 'hex'),
					])
				t.sock.write(Buffer.concat([request('0a8b', '1000'), request('09fe', '1001')]))
				log(
					`DEV151 SHOW MANAGER SUBSCRIPTIONS SENT sid=${sid.toString('hex')}; two captured read-only requests; no response required`,
				)
			} finally {
				busy = false
			}
		},
		// DEV151: sequential registration (anonymous replies), cross-object bounded reads.
		// Any incomplete group throws; caller must discard this entire snapshot and retry
		// on a fresh transport with the known-good reader. Never use this for native probes.
		async readMany(
			objects: readonly { name: string; fields: readonly { parameter: number; width: number }[] }[],
			valid: () => boolean,
			progress: (done: number, total: number) => void,
		) {
			if (stopped || busy || nativeSubscriptions || identifyClient || acknowledgeValues || current)
				throw new Error('Cross-object reader requires a fresh ordinary session')
			const ids = new Set<string>(),
				names = new Set<string>(),
				values = new Map<string, Map<number, Buffer>>()
			let total = 0,
				done = 0,
				registrations = 0,
				registrationMs = 0,
				parameterMs = 0
			for (const o of objects) {
				if (
					names.has(o.name) ||
					!o.fields.length ||
					new Set(o.fields.map((f) => f.parameter)).size !== o.fields.length ||
					o.fields.some((f) => !fullSnapshotReadAllowed(o.name, f.parameter, f.width))
				)
					throw new Error('Invalid cross-object plan ' + o.name)
				names.add(o.name)
				total += o.fields.length
				values.set(o.name, new Map())
			}
			if (!total || total > 4000 || objects.length > 800) throw new Error('Invalid cross-object plan size')
			const started = Date.now()
			const check = () => {
				if (stopped || !valid()) throw new Error('Cross-object snapshot invalidated')
				if (Date.now() - started > 25000) throw new Error('Cross-object snapshot deadline')
			}
			busy = true
			const cancel = setInterval(() => {
				if (!valid()) reset()
			}, 50)
			try {
				check()
				current = openTransport()
				connections++
				const t = current
				await t.ready
				for (let offset = 0; offset < objects.length; offset += 16) {
					check()
					const group = objects.slice(offset, offset + 16)
					const regStart = Date.now()
					for (const o of group) {
						check()
						const name = Buffer.from(o.name + '\0'),
							len = Buffer.alloc(2)
						len.writeUInt16BE(name.length)
						t.sock.write(Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, name, Buffer.from([0xf7])]))
						const deadline = Date.now() + 1800
						let found = false
						for (let i = 0; i < 128; i++) {
							const b = await t.frame(deadline)
							check()
							if (b.length !== 14 || !b.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))) continue
							if (t.tag() !== undefined && b[2] !== t.tag()) continue
							const sid = Buffer.from(b.subarray(11, 13))
							const sidKey = sid.toString('hex')
							if (ids.has(sidKey)) throw new Error('Duplicate object ID')
							ids.add(sidKey)
							t.setTag(b[2])
							t.registered.set(o.name, { sid, tag: b[2] })
							registrations++
							found = true
							break
						}
						if (!found) throw new Error('Registration missing ' + o.name)
					}
					registrationMs += Date.now() - regStart
					const readStart = Date.now(),
						fields = group.flatMap((o) =>
							o.fields.map((f) => ({ name: o.name, ...f, object: t.registered.get(o.name)! })),
						)
					for (let j = 0; j < fields.length; j += 32) {
						check()
						const chunk = fields.slice(j, j + 32),
							pending = new Map(chunk.map((f) => [f.object.sid.toString('hex') + ':' + f.parameter, f]))
						batches++
						t.sock.write(Buffer.concat(chunk.map((f) => makeMuteStateReadRequest(f.parameter, f.object.sid))))
						const deadline = Date.now() + 1800
						for (let i = 0; i < 256 && pending.size; i++) {
							const b = await t.frame(deadline)
							check()
							const param = b.readUInt16BE(7),
								k = b.subarray(3, 5).toString('hex') + ':' + param,
								f = pending.get(k)
							if (
								!f ||
								b[2] !== f.object.tag ||
								!b.subarray(5, 7).equals(f.object.sid) ||
								b.readUInt16BE(9) !== f.width
							)
								continue
							values.get(f.name)!.set(param, Buffer.from(b.subarray(11, -1)))
							pending.delete(k)
							done++
						}
						if (pending.size) throw new Error('Cross-object missing ' + pending.size + ' responses')
						progress(done, total)
					}
					parameterMs += Date.now() - readStart
				}
				check()
				if (done !== total || registrations !== objects.length) throw new Error('Cross-object incomplete snapshot')
				log(
					`DEV151 CROSS READ OK objects=${registrations} values=${done}/${total} batches=${batches} registrationMs=${registrationMs} parameterMs=${parameterMs} elapsedMs=${Date.now() - started}`,
				)
				return { values, attempts: registrations, retries: 0, incomplete: 0, halted: false }
			} catch (e) {
				reset()
				log(`DEV151 CROSS READ FAILED objects=${registrations} values=${done}/${total} ${String(e)}`)
				throw e
			} finally {
				clearInterval(cancel)
				busy = false
			}
		},
		async read(
			name: string,
			fields: readonly { parameter: number; width: number }[],
			onFrame?: (event: Event) => void,
		): Promise<Map<number, Buffer>> {
			if (stopped || busy) throw new Error('Processing session closed or busy')
			if (
				!fields.length ||
				fields.length > 32 ||
				fields.some((f) => !allowed(name, f.parameter, f.width) || nativeField(name, f.parameter, f.width))
			)
				throw new Error('Unsupported processing read target')
			busy = true
			const result = new Map<number, Buffer>()
			let stage = 'transport'
			try {
				if (!current) {
					current = openTransport()
					connections++
					log(`DEV125 TRANSPORT OPEN count=${connections}`)
				}
				const t = current
				await t.ready
				stage = 'object registration'
				let object = t.registered.get(name)
				if (!object) {
					const n = Buffer.from(name + '\0'),
						len = Buffer.alloc(2)
					len.writeUInt16BE(n.length)
					t.sock.write(Buffer.concat([Buffer.from('F00001000000010004', 'hex'), len, n, Buffer.from([0xf7])]))
					const deadline = Date.now() + 1800
					for (let i = 0; i < 128; i++) {
						const b = await t.frame(deadline)
						if (onFrame) onFrame(eventFor(t, b))
						if (b.length === 14 && b.subarray(3, 11).equals(Buffer.from('0001000000020002', 'hex'))) {
							if (t.tag() !== undefined && b[2] !== t.tag()) continue
							const sid = Buffer.from(b.subarray(11, 13))
							if ([...t.registered.values()].some((x) => x.sid.equals(sid))) throw new Error('Duplicate object ID')
							object = { sid, tag: b[2] }
							t.setTag(b[2])
							t.registered.set(name, object)
							break
						}
					}
					if (!object) throw new Error('Processing registration missing')
				}
				log(
					`DEV125 OBJECT ${name} tag=0x${object.tag.toString(16)} sid=${object.sid.toString('hex')} transport=${connections} registered=${t.registered.size}`,
				)
				stage = 'parameter reads'
				// Bounded pipeline within one registered object. Validate each reply's tag,
				// both object IDs, parameter and width; never promote unmatched data.
				for (let offset = 0; offset < fields.length; offset += window) {
					const group = fields.slice(offset, offset + window),
						pending = new Map(group.map((f) => [f.parameter, f.width]))
					if (pending.size !== group.length) throw new Error('Duplicate requested parameter')
					batches++
					t.sock.write(
						Buffer.concat(
							group.map((f) => {
								const request = makeMuteStateReadRequest(f.parameter, object.sid)
								if (nativeField(name, f.parameter, f.width)) request.writeUInt16BE(0, request.length - 3)
								return pairedRequest(request, object.sid, true)
							}),
						),
					)
					const deadline = Date.now() + (window > 1 ? 1800 : 1200)
					for (let i = 0; pending.size && i < 128 + group.length; i++) {
						const b = await t.frame(deadline)
						if (onFrame) onFrame(eventFor(t, b))
						if (b[2] !== object.tag || !b.subarray(3, 5).equals(object.sid) || !b.subarray(5, 7).equals(object.sid))
							continue
						const parameter = b.readUInt16BE(7),
							width = pending.get(parameter)
						if (width === undefined || b.readUInt16BE(9) !== width) continue
						result.set(parameter, Buffer.from(b.subarray(11, -1)))
						pending.delete(parameter)
					}
					if (pending.size) throw new Error(`Missing ${pending.size} pipelined parameter responses`)
				}
				return result
			} catch (e) {
				log(`DEV125 TRANSPORT RESET stage=${stage} object=${name} partial=${result.size}/${fields.length} ${String(e)}`)
				reset()
				if (window > 1) {
					window = 1
					fallback = true
					log('DEV136 PIPELINE FALLBACK: new transport, sequential requests for remaining reads')
				}
				if (result.size) return result
				throw new Error(`${stage}: ${String(e)}`, { cause: e })
			} finally {
				busy = false
			}
		},
	}
}
