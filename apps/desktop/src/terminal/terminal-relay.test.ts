import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { bindTerminalRelay } from './terminal-relay.ts'
import type { MessagePortMain } from 'electron'
import { createBrokerFrameReader, toBrokerFrame } from './terminal-pipe-frames.ts'

function wire(value: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(value))
  const buf = Buffer.alloc(4 + json.length)
  buf.writeUInt32BE(json.length)
  json.copy(buf, 4)
  return buf
}

test('Pipe reader accepts split headers and bodies, refuses oversize, cross-generation, stale, malformed', () => {
  const good = { kind: 'output', generation: 7, sequence: 1, text: '文' }
  const frame = wire(good)
  const values: unknown[] = []
  const accept = (value: unknown) => {
    values.push(value)
    return true
  }
  const parser = createBrokerFrameReader(7)
  assert.equal(parser.push(frame.subarray(0, 3), accept), true)
  assert.equal(parser.push(frame.subarray(3, 18), accept), true)
  assert.equal(parser.push(frame.subarray(18), accept), true)
  assert.deepEqual(values, [good])
  parser.revoke()
  assert.equal(parser.push(frame, accept), false)
  for (const bad of [
    wire({ ...good, generation: 8 }),
    wire({ ...good, cwd: '/private' }),
    wire({ ...good, text: 'x'.repeat(16_385) }),
    Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from([0, 0, 0, 2, 0xc0, 0x80]),
  ]) {
    assert.equal(
      createBrokerFrameReader(7).push(bad, () => {
        throw Error('not forwarded')
      }),
      false,
    )
  }
})

test('Pipe sends only canonical parsed request fields with correct size and generation', () => {
  const request = { kind: 'input', generation: 7, text: 'é' }
  const framed = toBrokerFrame(request, 7)
  assert.ok(framed)
  assert.equal(framed.bytes.readUInt32BE(0), Buffer.byteLength(JSON.stringify(request)))
  assert.deepEqual(JSON.parse(framed.bytes.subarray(4).toString()), request)
  assert.equal(toBrokerFrame({ ...request, argv: ['no'] }, 7), undefined)
  assert.equal(toBrokerFrame(request, 8), undefined)
})

test('Dedicated relay sends framed bytes to the child and stops on an epoch change', () => {
  const seen: unknown[] = []
  class Port extends EventEmitter {
    start() {}
    close() {
      this.emit('close')
    }
    postMessage(data: unknown) {
      seen.push(data)
    }
  }
  const port = new Port()
  const input = new PassThrough()
  const output = new PassThrough()
  const handled: Buffer[] = []
  input.on('data', (v: Buffer) => handled.push(v))
  let active = true
  let invalidations = 0
  bindTerminalRelay({
    generation: 7,
    port: port as unknown as MessagePortMain,
    toChild: input,
    fromChild: output,
    current: () => active,
    invalidate: () => {
      invalidations++
    },
  })
  const request = { kind: 'input', generation: 7, text: 'typed é' }
  port.emit('message', { data: request, ports: [] })
  assert.deepEqual(handled.splice(0), [wire(request)])
  output.write(wire({ kind: 'output', generation: 7, sequence: 1, text: 'only one' }))
  assert.equal(seen.length, 1)
  active = false
  port.emit('message', {
    data: { kind: 'input', generation: 7, text: 'must never write' },
    ports: [],
  })
  assert.deepEqual(handled, [])
  assert.equal(invalidations, 1)
  assert.equal(output.destroyed, true)
})

test('Dedicated relay rejects uncredited output from broker without queuing extra frames', () => {
  const seen: unknown[] = []
  class Port extends EventEmitter {
    start() {}
    close() {
      this.emit('close')
    }
    postMessage(data: unknown) {
      seen.push(data)
    }
  }
  const input = new PassThrough()
  const output = new PassThrough()
  const port = new Port()
  let stopped = 0
  const dispose = bindTerminalRelay({
    generation: 7,
    port: port as unknown as MessagePortMain,
    toChild: input,
    fromChild: output,
    current: () => true,
    invalidate: () => {
      stopped++
    },
  })
  output.write(wire({ kind: 'output', generation: 7, sequence: 1, text: 'first' }))
  output.write(wire({ kind: 'output', generation: 7, sequence: 2, text: 'not forwarded' }))
  assert.equal(seen.length, 1)
  assert.equal(stopped, 1)
  dispose()
  assert.equal(stopped, 1)
})

test('Transferred extra ports are closed before revoking the relay', () => {
  class Port extends EventEmitter {
    start() {}
    close() {
      this.emit('close')
    }
    postMessage() {
      throw Error('unexpected send')
    }
  }
  const port = new Port()
  const input = new PassThrough()
  const output = new PassThrough()
  let childPortClosed = false
  let stopped = 0
  bindTerminalRelay({
    generation: 7,
    port: port as unknown as MessagePortMain,
    toChild: input,
    fromChild: output,
    current: () => true,
    invalidate: () => {
      stopped++
    },
  })
  port.emit('message', {
    data: { kind: 'input', generation: 7, text: 'ignored' },
    ports: [
      {
        close() {
          childPortClosed = true
        },
      },
    ],
  })
  assert.equal(childPortClosed, true)
  assert.equal(stopped, 1)
})

test('Relay attempts port and both pipe closures independently even when any or all throw', () => {
  for (const failures of [['port'], ['input'], ['output'], ['port', 'input', 'output']]) {
    const closed: string[] = []
    class Port extends EventEmitter {
      start() {}
      close() {
        closed.push('port')
        if (failures.includes('port')) throw Error('raw port failure')
      }
      postMessage() {}
    }
    class Pipe extends PassThrough {
      readonly label: string
      constructor(label: string) {
        super()
        this.label = label
      }
      override destroy(error?: Error) {
        closed.push(this.label)
        if (failures.includes(this.label)) throw Error('raw pipe failure')
        return super.destroy(error)
      }
    }
    const dispose = bindTerminalRelay({
      generation: 1,
      port: new Port() as unknown as MessagePortMain,
      toChild: new Pipe('input'),
      fromChild: new Pipe('output'),
      current: () => true,
      invalidate: () => {},
    })
    assert.throws(dispose, /^Error: Terminal relay teardown failed$/)
    assert.throws(dispose, /^Error: Terminal relay teardown failed$/)
    assert.deepEqual(closed, ['port', 'input', 'output'])
  }
})

test('A throwing extra transferred port does not skip other ports, pipe cleanup or invalidation', () => {
  class Port extends EventEmitter {
    start() {}
    close() {}
    postMessage() {}
  }
  const input = new PassThrough()
  const output = new PassThrough()
  const port = new Port()
  let extraClosed = false
  let invalidated = 0
  const dispose = bindTerminalRelay({
    generation: 1,
    port: port as unknown as MessagePortMain,
    toChild: input,
    fromChild: output,
    current: () => true,
    invalidate: () => {
      invalidated++
    },
  })
  assert.doesNotThrow(() =>
    port.emit('message', {
      data: null,
      ports: [
        {
          close() {
            throw Error('first extra fails')
          },
        },
        {
          close() {
            extraClosed = true
          },
        },
      ],
    }),
  )
  assert.equal(extraClosed, true)
  assert.equal(input.destroyed, true)
  assert.equal(output.destroyed, true)
  assert.equal(invalidated, 1)
  assert.throws(dispose, /Terminal relay teardown failed/)
})
