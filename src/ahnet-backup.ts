import { legacyAhnetDisabled } from './protected-read.js'
import net from 'node:net'

// Experimental GLD AH-Net parameter reader. No writes to fader parameters.
// Caller must explicitly invoke it; there is no reconnect or retry.
export function makeReadRequest(channel: number): Buffer {
  if (!Number.isInteger(channel) || channel < 1 || channel > 48) throw new Error('Invalid channel')
  const id = channel - 1
  return Buffer.from([0xf0,0,1,0,0x49,0,1,0,6,0,10,0,0,0,0x49,0x16,id,0x16,id,0,1,0xf7])
}

export function decodeReadResponse(frame: Buffer, channel: number): number | undefined {
  const id = channel - 1
  if (frame.length !== 14 || frame[0] !== 0xf0 || frame[13] !== 0xf7 || frame[4] !== 0x49 || frame[6] !== 0x49 || frame[7] !== 0x16 || frame[8] !== id || frame[9] !== 0 || frame[10] !== 2) return undefined
  return frame.readUInt16BE(11)
}

export async function readRawSnapshot(host: string, channels: number[], onValue: (ch: number, raw: number) => void): Promise<void> {
  if (channels.length < 1 || channels.length > 3) throw new Error('Limited to three channels per session')
  const socket = legacyAhnetDisabled() as net.Socket
  let buffer = Buffer.alloc(0)
  let pending: { channel: number; resolve: (value: number) => void; reject: (reason: Error) => void } | undefined
  let closed = false
  const onData = (data: Buffer) => {
    buffer = Buffer.concat([buffer, data])
    while (buffer.length) {
      const start = buffer.indexOf(0xf0)
      if (start < 0) { buffer = Buffer.alloc(0); break }
      if (start) buffer = buffer.subarray(start)
      const end = buffer.indexOf(0xf7, 1)
      if (end < 0) { if (buffer.length > 4096) buffer = Buffer.alloc(0); break }
      const frame = buffer.subarray(0, end + 1)
      buffer = buffer.subarray(end + 1)
      if (pending) {
        const value = decodeReadResponse(frame, pending.channel)
        if (value !== undefined) {
          const resolve = pending.resolve
          pending = undefined
          resolve(value)
        }
      }
    }
  }
  socket.on('data', onData)
  socket.on('error', () => {}) // Error is reported by connect/close/timeout below.
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('AH-Net connect timeout')) }, 3000)
      socket.once('connect', () => { clearTimeout(timer); resolve() })
      socket.once('error', (error) => { clearTimeout(timer); reject(error) })
      socket.connect(51321, host)
    })
    for (const [index, channel] of channels.entries()) {
      if (closed || socket.destroyed) throw new Error('AH-Net connection closed')
      const value = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => { pending = undefined; reject(new Error(`No response for channel ${channel}; stopped`)) }, 3000)
        pending = {
          channel,
          resolve: (v) => { clearTimeout(timer); resolve(v) },
          reject: (err) => { clearTimeout(timer); reject(err) },
        }
        socket.write(makeReadRequest(channel))
      })
      onValue(channel, value)
      if (index < channels.length - 1) await new Promise<void>((resolve) => setTimeout(resolve, 2000))
    }
  } finally {
    closed = true
    pending?.reject(new Error('AH-Net reader stopped'))
    pending = undefined
    socket.removeAllListeners()
    socket.destroy()
  }
}
