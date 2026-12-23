import assert from 'node:assert/strict'
import { test } from 'vitest'
import { TerminalBroker } from './terminal-broker.ts'
import { byteCount, limits, parseRequest } from './terminal-protocol.ts'

const input = (generation = 1, text = 'sample') => ({ kind: 'input', generation, text })
const ack = (sequence: number, generation = 1) => ({ kind: 'ack', generation, sequence })

test('wire schema rejects start, native confirmation, path options, malformed shapes and dimensions', () => {
  assert.deepEqual(parseRequest(input()), input())
  for (const value of [
    { kind: 'start', generation: 1 },
    { kind: 'confirm', generation: 1, approved: true },
    { ...input(), cwd: 'renderer-supplied' },
    { ...input(), exe: 'renderer-supplied' },
    { ...input(), argv: [] },
    { ...input(), env: {} },
    { ...input(), serverToken: 'fake' },
    { ...input(), projectId: 'renderer-supplied' },
    Object.create(input()),
    { ...input(), [Symbol()]: 'extra' },
    { ...input(), generation: 1.1 },
    { ...input(), generation: 0 },
    { ...input(), generation: Number.MAX_SAFE_INTEGER + 1 },
    { kind: 'resize', generation: 1, columns: 1, rows: 0 },
    { kind: 'resize', generation: 1, columns: 301, rows: 80 },
    { kind: 'resize', generation: 1, columns: 80, rows: 121 },
  ]) {
    assert.equal(parseRequest(value), undefined)
  }
  let read = false
  const accessor = {
    kind: 'input',
    generation: 1,
    get text() {
      read = true
      return 'x'
    },
  }
  assert.equal(parseRequest(accessor), undefined)
  assert.equal(read, false)
})

test('UTF-8 budget uses bytes, handles astral code points and rejects lone surrogates', () => {
  assert.equal(byteCount('a\u0436界🔒', 10), 10)
  assert.equal(byteCount('a\u0436界🔒', 9), undefined)
  assert.equal(byteCount(String.fromCharCode(0xd800), 10), undefined)
  assert.equal(byteCount(String.fromCharCode(0xdc00), 10), undefined)
  assert.equal(parseRequest(input(1, '界'.repeat(1366))), undefined)
  assert.ok(parseRequest(input(1, '界'.repeat(1365))))
})

test('dispatch accepts only the bound port and current generation', () => {
  const port = {}
  const broker = new TerminalBroker(7, port)
  assert.deepEqual(broker.dispatch({}, input(7), 0), [])
  assert.deepEqual(broker.dispatch(port, input(6), 0), [])
  assert.deepEqual(broker.dispatch(port, input(7), 0), [{ kind: 'write', text: 'sample' }])
  assert.deepEqual(
    broker.dispatch(port, { kind: 'resize', generation: 7, columns: 80, rows: 24 }, 0),
    [{ kind: 'resize', columns: 80, rows: 24 }],
  )
})

test('host-clock input byte and event budgets reset; regressed time cannot mint credit', () => {
  const port = {}
  const broker = new TerminalBroker(1, port)
  for (let i = 0; i < 16; i++)
    assert.equal(broker.dispatch(port, input(1, 'x'.repeat(4096)), 10).length, 1)
  assert.deepEqual(broker.dispatch(port, input(), 10), [])
  assert.equal(broker.dispatch(port, input(), 1000).length, 1)
  assert.deepEqual(broker.dispatch(port, input(), 999), [])
  for (let i = 1; i < limits.inputEventsPerSecond; i++) {
    assert.equal(
      broker.dispatch(port, { kind: 'resize', generation: 1, columns: 80, rows: 24 }, 1000).length,
      1,
    )
  }
  assert.deepEqual(broker.dispatch(port, input(), 1000), [])
})

test('only one output frame in flight; exact ACK preserves order and ignores duplicate/stale ACKs', () => {
  const port = {}
  const broker = new TerminalBroker(1, port)
  const output = (sequence: number, text: string) => [
    { kind: 'send', message: { kind: 'output', sequence, generation: 1, text } },
  ]
  assert.deepEqual(broker.output(1, 'one', 0), output(1, 'one'))
  assert.deepEqual(broker.output(1, 'two', 1), [])
  assert.deepEqual(broker.output(2, 'wrong', 2), [])
  assert.deepEqual(broker.dispatch(port, ack(2), 3), [])
  assert.deepEqual(broker.dispatch({}, ack(1), 4), [])
  assert.deepEqual(broker.dispatch(port, ack(1, 2), 5), [])
  assert.deepEqual(broker.dispatch(port, ack(1), 6), output(2, 'two'))
  assert.deepEqual(broker.dispatch(port, ack(1), 7), [])
  assert.deepEqual(broker.dispatch(port, ack(2), 8), [])
})

test('buffer byte and frame pressure close without echoing discarded output', () => {
  for (const [chunk, count] of [
    ['sample', limits.outputBufferedFrames],
    ['a'.repeat(limits.outputChunkBytes), limits.outputBufferedBytes / limits.outputChunkBytes],
  ] as const) {
    const port = {}
    const broker = new TerminalBroker(1, port)
    for (let i = 0; i < count; i++) assert.equal(broker.output(1, chunk, i).length, i === 0 ? 1 : 0)
    assert.deepEqual(broker.output(1, chunk, count), [
      { kind: 'terminate', reason: 'output-limit' },
      { kind: 'send', message: { kind: 'closed', generation: 1, reason: 'output-limit' } },
    ])
    assert.deepEqual(broker.dispatch(port, ack(1), count + 1), [])
  }
})

test('invalid native frame is never sent and ACK timeout is enforced by broker clock', () => {
  const port = {}
  const oversized = new TerminalBroker(1, port)
  assert.equal(oversized.output(1, '😀'.repeat(4097), 0)[0]?.kind, 'terminate')
  const broker = new TerminalBroker(1, port)
  broker.output(1, 'one', 11)
  broker.output(1, 'discard', 12)
  assert.deepEqual(broker.tick(11 + limits.outputAckTimeoutMs - 1), [])
  assert.deepEqual(broker.tick(11 + limits.outputAckTimeoutMs), [
    { kind: 'terminate', reason: 'output-stalled' },
    { kind: 'send', message: { kind: 'closed', generation: 1, reason: 'output-stalled' } },
  ])
  assert.deepEqual(broker.dispatch(port, ack(1), 11 + limits.outputAckTimeoutMs), [])
})

test('stale callbacks are harmless; revocation emits no payload and drops all future effects', () => {
  const port = {}
  const broker = new TerminalBroker(2, port)
  broker.output(2, 'started', 1)
  broker.output(2, 'queued', 2)
  assert.deepEqual(broker.revoke(1), [])
  assert.deepEqual(broker.exit(1), [])
  assert.deepEqual(broker.revoke(2), [{ kind: 'terminate', reason: 'owner-revoked' }])
  assert.deepEqual(broker.revoke(2), [])
  assert.deepEqual(broker.exit(2), [])
  assert.deepEqual(broker.dispatch(port, input(2), 3), [])
  assert.deepEqual(broker.dispatch(port, ack(1, 2), 4), [])
  assert.deepEqual(broker.output(2, 'late', 5), [])
})

test('ordinary close and native exit terminate once with sanitized terminal-only metadata', () => {
  for (const end of ['owner-closed', 'broker-exit'] as const) {
    const port = {}
    const broker = new TerminalBroker(1, port)
    const result =
      end === 'owner-closed'
        ? broker.dispatch(port, { kind: 'close', generation: 1 }, 0)
        : broker.exit(1)
    assert.deepEqual(result, [
      { kind: 'terminate', reason: end },
      { kind: 'send', message: { kind: 'closed', generation: 1, reason: end } },
    ])
    assert.deepEqual(broker.exit(1), [])
  }
})
