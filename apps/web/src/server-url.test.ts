import { expect, test } from 'vitest'
import { resolveServerUrl } from './server-url.ts'
test('uses the default loopback endpoint', () =>
  expect(resolveServerUrl({ search: '' })).toEqual({ ok: true, url: 'ws://127.0.0.1:47821/ws' }))
test('uses the environment endpoint', () =>
  expect(resolveServerUrl({ search: '', envUrl: 'ws://[::1]:123/ws' })).toEqual({
    ok: true,
    url: 'ws://[::1]:123/ws',
  }))
test('query overrides environment', () =>
  expect(
    resolveServerUrl({
      search: '?server=ws%3A%2F%2Flocalhost%3A10%2Fws',
      envUrl: 'ws://localhost:1/ws',
    }),
  ).toEqual({ ok: true, url: 'ws://localhost:10/ws' }))
test.each([
  'ws://evil.example/ws',
  'http://localhost/ws',
  'wss://localhost/ws',
  'ws://user@localhost/ws',
  'ws://:pass@localhost/ws',
  'ws://user:pass@localhost/ws',
  'ws://localhost/ws#',
  'ws://localhost/ws/',
  'ws://localhost/WS',
  'ws://localhost:99999/ws',
  'ws://localhost/other',
  'invalid',
  'ws://localhost/ws#fragment',
])('rejects %s', (url) =>
  expect(resolveServerUrl({ search: '', envUrl: url })).toEqual({
    ok: false,
    error: 'Refusing non-loopback server URL: ' + url,
  }),
)
test('reports the rejected query value verbatim', () => {
  expect(resolveServerUrl({ search: '?server=ws%3A%2F%2Fevil.example%2Fws' })).toEqual({
    ok: false,
    error: 'Refusing non-loopback server URL: ws://evil.example/ws',
  })
})
test('canonicalizes scheme and host', () =>
  expect(resolveServerUrl({ search: '', envUrl: 'WS://LOCALHOST:47821/ws' })).toEqual({
    ok: true,
    url: 'ws://localhost:47821/ws',
  }))
test('uses the environment when the query value is empty', () =>
  expect(resolveServerUrl({ search: '?server=', envUrl: 'ws://localhost/ws' })).toEqual({
    ok: true,
    url: 'ws://localhost/ws',
  }))
test('uses the default when both overrides are empty', () =>
  expect(resolveServerUrl({ search: '?server=', envUrl: '' })).toEqual({
    ok: true,
    url: 'ws://127.0.0.1:47821/ws',
  }))
test('allows a query on the websocket endpoint', () => {
  const url = 'ws://localhost/ws?client=web'
  expect(resolveServerUrl({ search: new URLSearchParams({ server: url }).toString() })).toEqual({
    ok: true,
    url,
  })
})
