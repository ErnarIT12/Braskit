import { test, expect } from 'vitest'
import { parseServeArgs } from './cli.ts'
test('defaults to loopback and a random port', () => {
  expect(parseServeArgs(['serve'])).toEqual({ ok: true, options: { host: '127.0.0.1', port: 0 } })
})
test('accepts an explicit port', () => {
  expect(parseServeArgs(['serve', '--port', '47821'])).toEqual({
    ok: true,
    options: { host: '127.0.0.1', port: 47821 },
  })
})
test('accepts loopback hosts', () => {
  for (const host of ['::1', 'localhost'])
    expect(parseServeArgs(['serve', '--host', host]).ok).toBe(true)
})
test('rejects non-loopback hosts', () => {
  for (const host of ['0.0.0.0', '127.0.0.2', 'LOCALHOST', 'localhost.'])
    expect(parseServeArgs(['serve', '--host', host])).toEqual({
      ok: false,
      error: 'Refusing to listen on non-loopback host: ' + host,
    })
})
test('rejects bad ports, flags and commands', () => {
  for (const args of [
    [],
    ['other'],
    ['serve', 'extra'],
    ['serve', '--verbose'],
    ...['abc', '70000', '', '1.5', '-1'].map((port) => ['serve', '--port', port]),
  ])
    expect(parseServeArgs(args).ok).toBe(false)
})
