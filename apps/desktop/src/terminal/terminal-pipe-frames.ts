import { Buffer } from 'node:buffer'
import { byteCount, limits, parseRequest, positiveInteger } from './terminal-protocol.ts'
import type { Request, ToTerminal } from './terminal-protocol.ts'

const maxEncodedInput = limits.inputChunkBytes * 6 + 256
const maxEncodedOutput = limits.outputChunkBytes * 6 + 256

function encode(message: Request, maximum: number): Buffer | undefined {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  if (body.length > maximum) return undefined
  const framed = Buffer.allocUnsafe(4 + body.length)
  framed.writeUInt32BE(body.length)
  body.copy(framed, 4)
  return framed
}

export function toBrokerFrame(
  value: unknown,
  generation: number,
): { request: Request; bytes: Buffer } | undefined {
  const request = parseRequest(value)
  if (!request || request.generation !== generation) return undefined
  const bytes = encode(request, maxEncodedInput)
  return bytes && { request, bytes }
}

// The OS pipe is private to the verified worker process and carries only these response frames.
function toTerminal(value: unknown, generation: number): ToTerminal | undefined {
  if (typeof value !== 'object' || !value || Array.isArray(value)) return undefined
  const v = value as Record<string, unknown>
  if (v.generation !== generation) return undefined
  const keys = Object.keys(v)
  if (
    v.kind === 'output' &&
    keys.length === 4 &&
    positiveInteger(v.sequence) &&
    typeof v.text === 'string' &&
    byteCount(v.text, limits.outputChunkBytes) !== undefined
  ) {
    return { kind: 'output', generation, sequence: v.sequence, text: v.text }
  }
  const why = v.reason
  if (
    v.kind === 'closed' &&
    keys.length === 3 &&
    (why === 'owner-closed' ||
      why === 'owner-revoked' ||
      why === 'broker-exit' ||
      why === 'output-invalid' ||
      why === 'output-limit' ||
      why === 'output-stalled')
  ) {
    return { kind: 'closed', generation, reason: why }
  }
  return undefined
}

export function createBrokerFrameReader(generation: number) {
  const header = Buffer.alloc(4)
  let headerUsed = 0
  let body: Buffer | undefined
  let bodyUsed = 0
  let revoked = false
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
  const revoke = () => {
    revoked = true
    headerUsed = 0
    bodyUsed = 0
    body = undefined
  }
  return {
    revoke,
    push(chunk: Uint8Array, emit: (message: ToTerminal) => boolean): boolean {
      if (revoked || chunk.length > maxEncodedOutput + 4) return false
      let at = 0
      while (at < chunk.length && !revoked) {
        if (!body) {
          const take = Math.min(4 - headerUsed, chunk.length - at)
          header.set(chunk.subarray(at, at + take), headerUsed)
          at += take
          headerUsed += take
          if (headerUsed < 4) continue
          const size = header.readUInt32BE()
          if (size < 2 || size > maxEncodedOutput) {
            revoke()
            return false
          }
          body = Buffer.allocUnsafe(size)
        }
        const take = Math.min(body.length - bodyUsed, chunk.length - at)
        body.set(chunk.subarray(at, at + take), bodyUsed)
        at += take
        bodyUsed += take
        if (bodyUsed < body.length) continue
        let message: ToTerminal | undefined
        try {
          message = toTerminal(JSON.parse(utf8.decode(body)) as unknown, generation)
        } catch {
          // Neither malformed nor secret-bearing payloads may escape into error logs.
        }
        headerUsed = 0
        bodyUsed = 0
        body = undefined
        if (!message || !emit(message)) {
          revoke()
          return false
        }
      }
      return !revoked
    },
  }
}
