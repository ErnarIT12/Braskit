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
  'ws://localhost/other',
  'invalid',
  'ws://localhost/ws#fragment',
])('rejects %s', (url) =>
  expect(resolveServerUrl({ search: '', envUrl: url })).toEqual({
    ok: false,
    error: 'Refusing non-loopback server URL: ' + url,
  }),
)
