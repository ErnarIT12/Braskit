import { Buffer } from 'node:buffer'
import type { Readable, Writable } from 'node:stream'
import { TextDecoder } from 'node:util'

const MAX_BYTES = 32_768
const MAX_WAITING_FRAMES = 2
const MAX_ROOT = 4096
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i
export const projectControlVersion = 1

export type AuthorityProject = Readonly<{ id: string; name: string; canonicalRoot: string }>
export type ProjectControlRequest =
  | { kind: 'select-folder'; seq: number; nativeFolder: string }
  | { kind: 'release'; seq: number }
export type ProjectControlResponse =
  | { kind: 'hello'; version: 1 }
  | { kind: 'scope'; seq: number; project: AuthorityProject }
  | { kind: 'unavailable'; seq: number }
  | { kind: 'revoked'; seq: number }

export type ProjectControlPipes = Readonly<{ input: Readable; output: Writable }>

function object(data: unknown): Record<string, unknown> | undefined {
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : undefined
}
function ordinal(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
function root(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ROOT &&
    !value.includes('\0') &&
    value.isWellFormed()
  )
}
export function decodeProjectControlRequest(raw: unknown): ProjectControlRequest | undefined {
  const v = object(raw)
  if (!v || !ordinal(v.seq)) return undefined
  const n = Object.keys(v).length
  if (v.kind === 'select-folder' && n === 3 && root(v.nativeFolder)) {
    return { kind: 'select-folder', seq: v.seq, nativeFolder: v.nativeFolder }
  }
  return v.kind === 'release' && n === 2 ? { kind: 'release', seq: v.seq } : undefined
}
export function decodeAuthorityProject(raw: unknown): AuthorityProject | undefined {
  const v = object(raw)
  if (
    !v ||
    Object.keys(v).length !== 3 ||
    typeof v.id !== 'string' ||
    !UUID.test(v.id) ||
    typeof v.name !== 'string' ||
    !v.name.trim() ||
    v.name.length > 120 ||
    !v.name.isWellFormed() ||
    !root(v.canonicalRoot)
  )
    return undefined
  return { id: v.id, name: v.name, canonicalRoot: v.canonicalRoot }
}
export function decodeProjectControlResponse(raw: unknown): ProjectControlResponse | undefined {
  const v = object(raw)
  if (!v) return undefined
  const n = Object.keys(v).length
  if (v.kind === 'hello' && v.version === projectControlVersion && n === 2) {
    return { kind: 'hello', version: projectControlVersion }
  }
  if (!ordinal(v.seq)) return undefined
  if (v.kind === 'scope' && n === 3) {
    const project = decodeAuthorityProject(v.project)
    return project && { kind: 'scope', seq: v.seq, project }
  }
  return n === 2 && (v.kind === 'unavailable' || v.kind === 'revoked')
    ? { kind: v.kind, seq: v.seq }
    : undefined
}

// Dedicated inherited pipes only. Never instantiate this over the app's ready-line, stdin
// lifeline, loopback socket, credential, renderer IPC, or PTY data.
export function projectControlLink(pipes: ProjectControlPipes) {
  const { input, output } = pipes
  let active = true
  let writing = false
  let started = false
  const waiting: Buffer[] = []
  let ended: (() => void) | undefined
  let used = 0
  let filled = 0
  let body: Buffer | undefined
  const header = Buffer.alloc(4)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

  function close() {
    if (!active) return
    active = false
    body = undefined
    waiting.length = 0
    try {
      input.destroy()
    } catch {
      /* Continue closing the paired write pipe. */
    }
    try {
      output.destroy()
    } catch {
      /* The authority below is still revoked. */
    }
    const done = ended
    ended = undefined
    try {
      done?.()
    } catch {
      /* A revoked consumer cannot keep the private pipe alive. */
    }
  }
  function flush(): void {
    if (!active || writing) return
    if (output.destroyed || output.writableEnded || output.writableFinished) {
      close()
      return
    }
    const next = waiting.shift()
    if (!next) return
    writing = true
    try {
      output.write(next, (error) => {
        writing = false
        if (error) close()
        else flush()
      })
    } catch {
      close()
    }
  }

  return {
    start(receive: (message: unknown) => void, end: () => void): void {
      if (started || !active) throw new Error('Project control unavailable')
      started = true
      ended = end
      input.on('error', close)
      input.on('end', close)
      input.on('close', close)
      output.on('error', close)
      output.on('close', close)
      output.on('finish', close)
      if (
        input.destroyed ||
        input.readableEnded ||
        output.destroyed ||
        output.writableEnded ||
        output.writableFinished
      ) {
        close()
        return
      }
      input.on('data', (chunk: unknown) => {
        if (!active) return
        if (!(chunk instanceof Uint8Array) || chunk.length > MAX_BYTES * 2 + 8) {
          close()
          return
        }
        try {
          for (let at = 0; at < chunk.length && active;) {
            if (!body) {
              const count = Math.min(4 - used, chunk.length - at)
              header.set(chunk.subarray(at, at + count), used)
              used += count
              at += count
              if (used < 4) continue
              const size = header.readUInt32BE()
              if (size < 2 || size > MAX_BYTES) {
                close()
                return
              }
              body = Buffer.allocUnsafe(size)
            }
            const count = Math.min(body.length - filled, chunk.length - at)
            body.set(chunk.subarray(at, at + count), filled)
            filled += count
            at += count
            if (filled < body.length) continue
            const message = JSON.parse(text.decode(body)) as unknown
            body = undefined
            used = 0
            filled = 0
            receive(message)
          }
        } catch {
          close()
        }
      })
    },
    send(message: ProjectControlRequest | ProjectControlResponse): boolean {
      if (!active || !started) return false
      // At most one write plus a fixed short FIFO. The quick acquire/release path must not
      // drop an otherwise valid channel, yet a stalled peer cannot create an unbounded queue.
      if (waiting.length >= MAX_WAITING_FRAMES) {
        close()
        return false
      }
      try {
        const json = Buffer.from(JSON.stringify(message), 'utf8')
        if (json.length > MAX_BYTES) {
          close()
          return false
        }
        const frame = Buffer.allocUnsafe(4 + json.length)
        frame.writeUInt32BE(json.length)
        json.copy(frame, 4)
        waiting.push(frame)
        flush()
        return active
      } catch {
        close()
        return false
      }
    },
    close,
  }
}
