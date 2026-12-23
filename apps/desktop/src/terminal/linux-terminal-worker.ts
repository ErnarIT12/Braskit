import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { closeSync, writeSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { Duplex, Readable, Writable } from 'node:stream'
import { setTimeout } from 'node:timers'
import { TerminalBroker, type Effect } from './terminal-broker.ts'
import { limits, parseRequest, positiveInteger, type ToTerminal } from './terminal-protocol.ts'
import { createOutputFilter } from './terminal-output-filter.ts'
import { createTerminalOrderedWrite } from './terminal-ordered-write.ts'

const MAX_FRAME = limits.inputChunkBytes * 6 + 256

// Runs in the dedicated bundled Node process, never from Electron Main, the app server,
// or the generic app renderer. fd3 is a read-only native folder pin owned by Main.
export function runLinuxTerminalWorker(
  generation: number,
  supervisor: string,
  device: string,
  inode: string,
) {
  if (
    process.platform !== 'linux' ||
    !positiveInteger(generation) ||
    !isAbsolute(supervisor) ||
    !/^\d{1,20}$/.test(device) ||
    !/^\d{1,20}$/.test(inode)
  )
    return false

  const child = spawn(supervisor, [device, inode], {
    env: {},
    cwd: '/',
    stdio: ['pipe', 'pipe', 'ignore', 3, 5, 'pipe'],
    windowsHide: true,
  })
  const { stdin: nativeInput, stdout: nativeOutput } = child
  const extra: readonly unknown[] = child.stdio
  const accepted = extra[5]
  if (
    !(nativeInput instanceof Writable) ||
    !(nativeOutput instanceof Readable) ||
    !(accepted instanceof Duplex)
  ) {
    child.on('error', () => {})
    for (const descriptor of extra)
      if (descriptor instanceof Readable || descriptor instanceof Writable) descriptor.destroy()
    return false
  }
  const supervisorInput = nativeInput
  const output = nativeOutput
  const launchSignal = accepted
  const channel = {}
  const broker = new TerminalBroker(generation, channel)
  const filter = createOutputFilter()
  const clock = () => Math.floor(performance.now())
  const inputUtf8 = new TextDecoder('utf-8', { fatal: true })
  const outputUtf8 = new TextDecoder('utf-8')
  let ready = false
  let terminating = false
  let notifying = false
  let awaitingAck: number | undefined
  let closed = false
  let head = Buffer.alloc(4)
  let headUsed = 0
  let body = Buffer.alloc(0)
  let bodyUsed = 0
  const writes = createTerminalOrderedWrite({
    write: (bytes, done) => {
      supervisorInput.write(bytes, done)
    },
    valid: () => ready && !terminating,
    failure: terminate,
    maxFrames: 8,
    maxBytes: 8 * (limits.inputChunkBytes + 3),
  })

  function terminate() {
    if (terminating) return
    terminating = true
    clearTimeout(startDeadline)
    clearInterval(checkCredit)
    process.stdin.pause()
    writes.close()
    // The native supervisor also has a separate lifeline inherited directly from Main.
    launchSignal.destroy()
    supervisorInput.destroy()
    output.destroy()
    if (!ready) {
      try {
        closeSync(4)
      } catch {
        /* Main has already retired the private descriptor. */
      }
    }
  }

  function send(value: ToTerminal) {
    if (notifying || terminating) {
      terminate()
      return
    }
    if (value.kind === 'output') awaitingAck = value.sequence
    const bytes = Buffer.from(JSON.stringify(value), 'utf8')
    const frame = Buffer.alloc(4 + bytes.length)
    frame.writeUInt32BE(bytes.length)
    bytes.copy(frame, 4)
    notifying = true
    process.stdout.write(frame, (error) => {
      notifying = false
      if (error) terminate()
      else if (!awaitingAck && !terminating) pullOutput()
    })
  }

  function apply(effects: readonly Effect[]) {
    for (const effect of effects) {
      if (terminating) return
      if (effect.kind === 'terminate') {
        terminate()
        return
      }
      if (effect.kind === 'send') {
        send(effect.message)
        continue
      }
      const input = effect.kind === 'write' ? Buffer.from(effect.text, 'utf8') : Buffer.alloc(4)
      if (effect.kind === 'resize') {
        input.writeUInt16BE(effect.columns)
        input.writeUInt16BE(effect.rows, 2)
      }
      const frame = Buffer.alloc(3 + input.length)
      frame[0] = effect.kind === 'write' ? 1 : 2
      frame.writeUInt16BE(input.length, 1)
      input.copy(frame, 3)
      if (!writes.push(frame)) return
    }
  }

  function receive(chunk: Buffer) {
    if (terminating || !ready || chunk.length > 65_536) {
      terminate()
      return
    }
    let offset = 0
    while (offset < chunk.length && !terminating) {
      if (headUsed < 4) {
        const count = Math.min(4 - headUsed, chunk.length - offset)
        chunk.copy(head, headUsed, offset, offset + count)
        headUsed += count
        offset += count
        if (headUsed < 4) continue
        const size = head.readUInt32BE()
        if (size < 2 || size > MAX_FRAME) {
          terminate()
          return
        }
        body = Buffer.alloc(size)
      }
      const count = Math.min(body.length - bodyUsed, chunk.length - offset)
      chunk.copy(body, bodyUsed, offset, offset + count)
      bodyUsed += count
      offset += count
      if (bodyUsed !== body.length) continue
      try {
        const request = parseRequest(JSON.parse(inputUtf8.decode(body)) as unknown)
        head = Buffer.alloc(4)
        body = Buffer.alloc(0)
        headUsed = bodyUsed = 0
        if (!request || request.generation !== generation) {
          terminate()
          return
        }
        if (request.kind === 'ack') {
          if (request.sequence !== awaitingAck) {
            terminate()
            return
          }
          awaitingAck = undefined
          apply(broker.dispatch(channel, request, clock()))
          if (!awaitingAck && !notifying && !terminating) pullOutput()
        } else {
          apply(broker.dispatch(channel, request, clock()))
        }
      } catch {
        terminate()
        return
      }
    }
  }

  const startDeadline = setTimeout(terminate, 3_750)
  const checkCredit = setInterval(() => apply(broker.tick(clock())), 250)
  launchSignal.on('error', terminate)
  launchSignal.on('data', (value: Buffer) => {
    if (ready || value.length !== 1 || value[0] !== 0x52 || terminating) {
      terminate()
      return
    }
    try {
      if (writeSync(4, 'R') !== 1) {
        terminate()
        return
      }
      closeSync(4)
    } catch {
      terminate()
      return
    }
    ready = true
    clearTimeout(startDeadline)
    process.stdin.resume()
    pullOutput()
  })
  launchSignal.on('end', () => {
    if (!ready) terminate()
  })
  process.stdin.on('data', receive)
  process.stdin.pause()
  process.stdin.on('end', terminate)
  process.stdin.on('close', terminate)
  process.stdin.on('error', terminate)
  process.stdout.on('error', terminate)
  supervisorInput.on('error', terminate)

  // One small decoded chunk per UI credit. Readable's buffer is separate and bounded.
  function pullOutput() {
    if (!ready || awaitingAck || notifying || terminating) return
    while (output.readableLength > 0 && !awaitingAck && !notifying && !terminating) {
      const chunk: unknown = output.read(Math.min(output.readableLength, 4096))
      if (!(chunk instanceof Buffer) || chunk.length > 4096) {
        terminate()
        return
      }
      const text = filter.push(outputUtf8.decode(chunk, { stream: true }))
      if (text) apply(broker.output(generation, text, clock()))
    }
  }
  output.on('readable', pullOutput)
  output.on('error', terminate)
  child.on('error', terminate)
  child.once('close', (exit) => {
    if (closed) return
    closed = true
    terminate()
    process.exitCode = exit === 0 ? 0 : 1
    process.stdin.destroy()
  })
  return true
}
