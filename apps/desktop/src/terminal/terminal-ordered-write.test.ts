import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'vitest'
import { createTerminalOrderedWrite } from './terminal-ordered-write.ts'

function delayed() {
  const sent: number[] = []
  const callbacks: ((error?: Error | null) => void)[] = []
  let valid = true
  let failures = 0
  const fifo = createTerminalOrderedWrite({
    write(bytes, done) {
      sent.push(bytes[0] ?? 0)
      callbacks.push(done)
    },
    valid: () => valid,
    failure() {
      failures++
    },
    maxFrames: 3,
    maxBytes: 3,
  })
  return {
    fifo,
    sent,
    callbacks,
    failCount: () => failures,
    revoke() {
      valid = false
    },
  }
}

test('coalesced ordered manual frames wait until each preceding write completes', () => {
  const f = delayed()
  for (const code of [1, 2, 3]) equal(f.fifo.push(Uint8Array.of(code)), true)
  deepEqual(f.sent, [1])
  f.callbacks.shift()?.()
  deepEqual(f.sent, [1, 2])
  f.callbacks.shift()?.()
  deepEqual(f.sent, [1, 2, 3])
  f.callbacks.shift()?.()
  equal(f.failCount(), 0)
})

test('bounded overflow or revoked owner cannot flush another frame', () => {
  const overflow = delayed()
  for (const code of [1, 2, 3]) equal(overflow.fifo.push(Uint8Array.of(code)), true)
  equal(overflow.fifo.push(Uint8Array.of(4)), false)
  overflow.callbacks.shift()?.()
  deepEqual(overflow.sent, [1])
  equal(overflow.failCount(), 1)

  const revoked = delayed()
  equal(revoked.fifo.push(Uint8Array.of(1)), true)
  equal(revoked.fifo.push(Uint8Array.of(2)), true)
  revoked.revoke()
  revoked.callbacks.shift()?.()
  deepEqual(revoked.sent, [1])
  equal(revoked.failCount(), 1)
})
