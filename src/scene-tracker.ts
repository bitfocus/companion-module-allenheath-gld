/**
 * Read-only GLD scene identification from incoming MIDI Bank Select CC 0
 * followed by Program Change. No outgoing scene command can mark a scene
 * observed. A newly established connection starts with an unknown bank.
 *
 * GLD MIDI/TCP Protocol v1.4: bank 0-3, program 0-127, scenes 1-500.
 */
export type SceneStatus = 'unknown' | 'requested' | 'observed' | 'unverified'

export type SceneSnapshot = {
  bank: number | undefined
  current: number | undefined
  lastRequested: number | undefined
  status: SceneStatus
}

export class SceneTracker {
  private bank: number | undefined
  private current: number | undefined
  private lastRequested: number | undefined
  private status: SceneStatus = 'unknown'

  reset(): void {
    this.bank = undefined
    this.current = undefined
    this.lastRequested = undefined
    this.status = 'unknown'
  }

  selectBank(bank: number): boolean {
    // Explicitly invalidate an invalid bank; never reuse the previous bank.
    this.bank = Number.isInteger(bank) && bank >= 0 && bank <= 3 ? bank : undefined
    return this.bank !== undefined
  }

  request(scene: number): void {
    if (!Number.isInteger(scene) || scene < 1 || scene > 500) throw new RangeError('Invalid scene request')
    // Sending an outgoing recall isn't evidence of a completed mixer recall.
    this.current = undefined
    this.lastRequested = scene
    this.status = 'requested'
  }

  observeProgram(program: number): number | undefined {
    const scene = this.bank === undefined || !Number.isInteger(program) || program < 0 || program > 127
      ? undefined : this.bank * 128 + program + 1
    if (scene === undefined || scene > 500) {
      this.current = undefined
      this.status = 'unknown'
      return undefined
    }
    this.current = scene
    this.status = 'observed'
    return scene
  }

  expireRequest(scene: number): boolean {
    if (this.status !== 'requested' || this.lastRequested !== scene) return false
    this.status = 'unverified'
    return true
  }

  snapshot(): SceneSnapshot {
    return { bank: this.bank, current: this.current, lastRequested: this.lastRequested, status: this.status }
  }
}
