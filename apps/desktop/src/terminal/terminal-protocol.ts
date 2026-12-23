// Private prototype; do not import into Braskit's general preload or server.
export const limits = {
  inputChunkBytes: 4096,
  inputBytesPerSecond: 65_536,
  inputEventsPerSecond: 64,
  outputChunkBytes: 16_384,
  outputBufferedBytes: 262_144,
  outputBufferedFrames: 32,
  outputAckTimeoutMs: 15_000,
  maxColumns: 300,
  maxRows: 120,
} as const

export type Request =
  | { kind: 'input'; generation: number; text: string }
  | { kind: 'resize'; generation: number; columns: number; rows: number }
  | { kind: 'ack'; generation: number; sequence: number }
  | { kind: 'close'; generation: number }

export type CloseReason =
  | 'owner-closed'
  | 'owner-revoked'
  | 'broker-exit'
  | 'output-invalid'
  | 'output-limit'
  | 'output-stalled'

export type ToTerminal =
  | { kind: 'output'; generation: number; sequence: number; text: string }
  | { kind: 'closed'; generation: number; reason: CloseReason }

// A bounded UTF-8 count with no buffer allocation. Reject malformed UTF-16 sequences.
export function byteCount(text: string, limit: number): number | undefined {
  if (text.length < 1 || text.length > limit) return undefined
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const lower = text.charCodeAt(++i)
      if (!(lower >= 0xdc00 && lower <= 0xdfff)) return undefined
      bytes += 4
    } else {
      if (unit >= 0xdc00 && unit <= 0xdfff) return undefined
      bytes += unit <= 0x7f ? 1 : unit <= 0x7ff ? 2 : 3
    }
    if (bytes > limit) return undefined
  }
  return bytes
}

function readOwnData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

function exactKeys(value: object, keys: readonly string[]): boolean {
  const own = Reflect.ownKeys(value)
  return own.length === keys.length && keys.every((key) => own.includes(key))
}

export function positiveInteger(value: unknown, upper = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= upper
}

// Input from structured-cloned data only; this schema is not a port quota or identity check.
export function parseRequest(input: unknown): Request | undefined {
  if (!input || typeof input !== 'object') return undefined
  try {
    const prototype: unknown = Object.getPrototypeOf(input)
    if (prototype !== Object.prototype && prototype !== null) return undefined
    const generation = readOwnData(input, 'generation')
    if (!positiveInteger(generation)) return undefined
    switch (readOwnData(input, 'kind')) {
      case 'input': {
        const text = readOwnData(input, 'text')
        return exactKeys(input, ['kind', 'generation', 'text']) &&
          typeof text === 'string' &&
          byteCount(text, limits.inputChunkBytes) !== undefined
          ? { kind: 'input', generation, text }
          : undefined
      }
      case 'resize': {
        const columns = readOwnData(input, 'columns')
        const rows = readOwnData(input, 'rows')
        return exactKeys(input, ['kind', 'generation', 'columns', 'rows']) &&
          positiveInteger(columns, limits.maxColumns) &&
          positiveInteger(rows, limits.maxRows)
          ? { kind: 'resize', generation, columns, rows }
          : undefined
      }
      case 'ack': {
        const sequence = readOwnData(input, 'sequence')
        return exactKeys(input, ['kind', 'generation', 'sequence']) && positiveInteger(sequence)
          ? { kind: 'ack', generation, sequence }
          : undefined
      }
      case 'close':
        return exactKeys(input, ['kind', 'generation']) ? { kind: 'close', generation } : undefined
      default:
        return undefined
    }
  } catch {
    return undefined
  }
}
