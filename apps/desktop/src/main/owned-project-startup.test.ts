import { PassThrough } from 'node:stream'
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { protectOwnedProjectStartup } from './owned-project-startup.ts'

test('optional authority setup throwing closes both handles without escaping the ready listener', () => {
  const input = new PassThrough()
  const output = new PassThrough()
  const setup = protectOwnedProjectStartup({ input, output }, () => {
    throw Error('synthetic')
  })
  assert.equal(setup.activate(), undefined)
  assert.equal(input.destroyed, true)
  assert.equal(output.destroyed, true)
})

test('early input error and preclosed output never reach authority factory', () => {
  for (const kind of ['input-error', 'preclosed'] as const) {
    const input = new PassThrough()
    const output = new PassThrough()
    let created = 0
    const factory = () => {
      created++
      return {
        close() {},
        ready: () => true,
        async acquireNativeFolder() {
          return undefined
        },
      }
    }
    if (kind === 'preclosed') output.end()
    const setup = protectOwnedProjectStartup({ input, output }, factory)
    if (kind === 'input-error') input.emit('error', Error('synthetic'))
    assert.equal(setup.activate(), undefined)
    assert.equal(created, 0)
    assert.equal(input.destroyed, true)
    assert.equal(output.destroyed, true)
  }
})

test('authority created while its pipe finishes is closed rather than published', () => {
  const input = new PassThrough()
  const output = new PassThrough()
  let closed = 0
  const close = () => {
    closed++
  }
  const setup = protectOwnedProjectStartup({ input, output }, () => {
    output.end()
    return {
      close,
      ready: () => true,
      async acquireNativeFolder() {
        return undefined
      },
    }
  })
  assert.equal(setup.activate(), undefined)
  assert.equal(closed, 1)
  assert.equal(input.destroyed, true)
  assert.equal(output.destroyed, true)
})
