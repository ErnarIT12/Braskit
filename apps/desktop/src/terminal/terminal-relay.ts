import type { Readable, Writable } from 'node:stream'
import type { MessagePortMain } from 'electron'
import { createBrokerFrameReader, toBrokerFrame } from './terminal-pipe-frames.ts'
import { createTerminalOrderedWrite } from './terminal-ordered-write.ts'

type Port = Pick<MessagePortMain, 'on' | 'start' | 'postMessage' | 'close'>
type Input = Pick<Writable, 'on' | 'write' | 'destroy'>
type Output = Pick<Readable, 'on' | 'destroy'>

export class TerminalRelaySetupError extends Error {
  readonly cleanupFailed: boolean

  constructor(cleanupFailed: boolean) {
    super('Terminal relay setup failed')
    this.cleanupFailed = cleanupFailed
  }
}

export function bindTerminalRelay(options: {
  generation: number
  port: Port
  toChild: Input
  fromChild: Output
  current(): boolean
  invalidate(): void
}) {
  const { generation, port, toChild, fromChild, current, invalidate } = options
  const reader = createBrokerFrameReader(generation)
  let closed = false
  let pendingSequence: number | undefined
  let lastSequence = 0
  let receivedClose = false
  let stepping = false
  let cleanupFailed = false
  const writes = createTerminalOrderedWrite({
    write: (bytes, done) => {
      toChild.write(bytes, done)
    },
    valid: () => !closed && current(),
    failure: stop,
    maxFrames: 8,
    maxBytes: 65_536,
  })
  function closeResource(action: () => void): void {
    try {
      action()
    } catch {
      cleanupFailed = true
    }
  }
  function dispose() {
    if (!closed) {
      closed = true
      reader.revoke()
      writes.close()
      closeResource(() => port.close())
      closeResource(() => toChild.destroy())
      closeResource(() => fromChild.destroy())
    }
    // A self-stop may be followed by owner cleanup. Retain the failure for the owner
    // so that it quarantines this session even if a subsequent native kill succeeds.
    if (cleanupFailed) throw new Error('Terminal relay teardown failed')
  }
  function stop() {
    if (closed) return
    try {
      dispose()
    } catch {
      // The controller, not this data path, owns job termination and error handling.
    } finally {
      invalidate()
    }
  }
  try {
    port.on('message', (event) => {
      if (event.ports.length) {
        for (const extra of event.ports) closeResource(() => extra.close())
        stop()
        return
      }
      if (closed || receivedClose || !current()) {
        stop()
        return
      }
      const frame = toBrokerFrame(event.data as unknown, generation)
      if (!frame) {
        stop()
        return
      }
      const { request } = frame
      if (request.kind === 'ack') {
        if (pendingSequence !== request.sequence) {
          stop()
          return
        }
        pendingSequence = undefined
      }
      if (!writes.push(frame.bytes)) stop()
    })
    fromChild.on('data', (chunk: unknown) => {
      if (closed || !current() || stepping || !(chunk instanceof Uint8Array)) {
        stop()
        return
      }
      stepping = true
      try {
        const accepted = reader.push(chunk, (message) => {
          if (closed || receivedClose || !current()) return false
          if (message.kind === 'output') {
            if (pendingSequence !== undefined || message.sequence !== lastSequence + 1) return false
            lastSequence = message.sequence
            pendingSequence = message.sequence
          } else {
            receivedClose = true
          }
          port.postMessage(message)
          return true
        })
        if (!accepted) stop()
      } catch {
        stop()
      } finally {
        stepping = false
      }
    })
    fromChild.on('error', stop)
    fromChild.on('close', stop)
    toChild.on('error', stop)
    toChild.on('close', stop)
    port.on('close', stop)
    port.start()
  } catch {
    try {
      dispose()
    } catch {
      /* The launching controller still owns the job. */
    }
    throw new TerminalRelaySetupError(cleanupFailed)
  }
  // The owner must dispose the port and both pipes before admitting another generation.
  return dispose
}
