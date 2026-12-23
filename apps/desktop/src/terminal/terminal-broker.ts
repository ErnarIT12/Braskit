import { byteCount, limits, parseRequest, positiveInteger } from './terminal-protocol.ts'
import type { CloseReason, ToTerminal } from './terminal-protocol.ts'

// Effects are for the isolated broker adapter, not the general main process or server.
export type Effect =
  | { kind: 'write'; text: string }
  | { kind: 'resize'; columns: number; rows: number }
  | { kind: 'send'; message: ToTerminal }
  | { kind: 'terminate'; reason: CloseReason }

type Chunk = { text: string; bytes: number }
type InFlight = { sequence: number; bytes: number; sentAt: number }

export class TerminalBroker {
  readonly #generation: number
  #port: object | undefined
  #closed = false
  #now = 0
  #window = -1
  #inputBytes = 0
  #inputEvents = 0
  #bufferedBytes = 0
  #nextSequence = 1
  #queued: Chunk[] = []
  #flight: InFlight | undefined

  constructor(generation: number, boundPort: object) {
    if (!positiveInteger(generation)) throw new Error('Invalid terminal generation')
    this.#generation = generation
    this.#port = boundPort
  }

  dispatch(port: object, value: unknown, now: number): Effect[] {
    if (this.#closed || port !== this.#port || !this.#clock(now)) return []
    const request = parseRequest(value)
    if (!request || request.generation !== this.#generation) return []
    if (request.kind === 'close') return this.#close('owner-closed', true)
    if (this.#stalled()) return this.#close('output-stalled', true)
    if (request.kind === 'ack') {
      if (!this.#flight || request.sequence !== this.#flight.sequence) return []
      this.#bufferedBytes -= this.#flight.bytes
      this.#flight = undefined
      return this.#pump()
    }
    if (request.kind === 'resize') {
      return this.#spend(0)
        ? [{ kind: 'resize', columns: request.columns, rows: request.rows }]
        : []
    }
    const bytes = byteCount(request.text, limits.inputChunkBytes)
    return bytes !== undefined && this.#spend(bytes) ? [{ kind: 'write', text: request.text }] : []
  }

  // Only the native adapter feeds output. The adapter must decode incrementally and split
  // large OS reads at code point boundaries before offering them to this bounded model.
  output(generation: number, text: string, now: number): Effect[] {
    if (this.#closed || generation !== this.#generation || !this.#clock(now)) return []
    if (this.#stalled()) return this.#close('output-stalled', true)
    if (text === '') return []
    const bytes = byteCount(text, limits.outputChunkBytes)
    if (bytes === undefined) return this.#close('output-invalid', true)
    if (
      this.#bufferedBytes + bytes > limits.outputBufferedBytes ||
      this.#queued.length + (this.#flight ? 1 : 0) >= limits.outputBufferedFrames
    ) {
      return this.#close('output-limit', true)
    }
    this.#queued.push({ text, bytes })
    this.#bufferedBytes += bytes
    return this.#pump()
  }

  tick(now: number): Effect[] {
    if (this.#closed || !this.#clock(now) || !this.#stalled()) return []
    return this.#close('output-stalled', true)
  }

  revoke(generation: number): Effect[] {
    // On destroy/reload/project change, never send queued content or a close notification.
    return generation === this.#generation ? this.#close('owner-revoked', false) : []
  }

  exit(generation: number): Effect[] {
    // This first cut chooses immediate, bounded close rather than persistent scrollback.
    return generation === this.#generation ? this.#close('broker-exit', true) : []
  }

  #clock(now: number): boolean {
    if (!Number.isSafeInteger(now) || now < this.#now) return false
    this.#now = now
    return true
  }

  #stalled(): boolean {
    return !!this.#flight && this.#now - this.#flight.sentAt >= limits.outputAckTimeoutMs
  }

  #spend(bytes: number): boolean {
    const window = Math.floor(this.#now / 1000)
    if (window !== this.#window) {
      this.#window = window
      this.#inputBytes = 0
      this.#inputEvents = 0
    }
    if (
      this.#inputBytes + bytes > limits.inputBytesPerSecond ||
      this.#inputEvents >= limits.inputEventsPerSecond
    ) {
      return false
    }
    this.#inputBytes += bytes
    this.#inputEvents++
    return true
  }

  #pump(): Effect[] {
    if (this.#flight || this.#queued.length === 0) return []
    if (this.#nextSequence === Number.MAX_SAFE_INTEGER) return this.#close('output-limit', true)
    const chunk = this.#queued.shift()
    if (!chunk) return [] // Keep the indexed access narrow even under strict TypeScript.
    const sequence = this.#nextSequence++
    this.#flight = { sequence, bytes: chunk.bytes, sentAt: this.#now }
    return [
      {
        kind: 'send',
        message: { kind: 'output', generation: this.#generation, sequence, text: chunk.text },
      },
    ]
  }

  #close(reason: CloseReason, notify: boolean): Effect[] {
    if (this.#closed) return []
    this.#closed = true
    this.#port = undefined
    this.#flight = undefined
    this.#queued = []
    this.#bufferedBytes = 0
    return [
      { kind: 'terminate', reason },
      ...(notify
        ? [
            {
              kind: 'send',
              message: { kind: 'closed', generation: this.#generation, reason },
            } as const,
          ]
        : []),
    ]
  }
}
