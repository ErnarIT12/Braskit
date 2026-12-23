import { test, expect } from 'vitest'
import { parseServeArgs } from './cli.ts'
test('defaults to loopback and a random port', () => {
  expect(parseServeArgs(['serve'])).toEqual({
    ok: true,
    options: { allowOrigins: [], lifeline: null, printLogin: null, host: '127.0.0.1', port: 0 },
  })
})
test('accepts an explicit port', () => {
  expect(parseServeArgs(['serve', '--port', '47821'])).toEqual({
    ok: true,
    options: { allowOrigins: [], lifeline: null, printLogin: null, host: '127.0.0.1', port: 47821 },
  })
})
test('accepts loopback hosts', () => {
  for (const host of ['::1', 'localhost'])
    expect(parseServeArgs(['serve', '--host', host]).ok).toBe(true)
})
test('rejects non-loopback hosts', () => {
  for (const host of [
    '0.0.0.0',
    '127.0.0.2',
    'LOCALHOST',
    'localhost.',
    '[::1]',
    '::',
    '::ffff:127.0.0.1',
  ])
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

test.each([['--host=0.0.0.0'], ['--host', '::1', '--host', '0.0.0.0']])(
  'rejects a non-loopback final host in %s',
  (...args) => {
    expect(parseServeArgs(['serve', ...args])).toEqual({
      ok: false,
      error: 'Refusing to listen on non-loopback host: 0.0.0.0',
    })
  },
)
test('parses launch options', () => {
  expect(
    parseServeArgs([
      'serve',
      '--home',
      'dir',
      '--allow-origin',
      'https://a',
      '--allow-origin',
      'https://b',
      '--lifeline',
      'stdin',
      '--print-login',
      'http://localhost:5173',
    ]),
  ).toMatchObject({
    ok: true,
    options: {
      home: 'dir',
      allowOrigins: ['https://a', 'https://b'],
      lifeline: 'stdin',
      printLogin: 'http://localhost:5173',
    },
  })
})
test.each([
  ['--allow-origin', 'null'],
  ['--lifeline', 'file'],
  ['--home', ''],
  ['--print-login', 'javascript:foo'],
])('rejects invalid %s', (...args) => expect(parseServeArgs(['serve', ...args]).ok).toBe(false))

test('desktop project control requires an owned stdin lifeline and rejects dev origins and login links', () => {
  expect(parseServeArgs(['serve', '--desktop-project-control'])).toMatchObject({ ok: false })
  expect(
    parseServeArgs([
      'serve',
      '--lifeline',
      'stdin',
      '--desktop-project-control',
      '--allow-origin',
      'https://dev',
    ]),
  ).toMatchObject({ ok: false })
  expect(
    parseServeArgs([
      'serve',
      '--lifeline',
      'stdin',
      '--desktop-project-control',
      '--print-login',
      'http://localhost:5173',
    ]),
  ).toMatchObject({ ok: false })
  expect(
    parseServeArgs(['serve', '--lifeline', 'stdin', '--desktop-project-control']),
  ).toMatchObject({
    ok: true,
    options: { desktopProjectControl: true },
  })
})
