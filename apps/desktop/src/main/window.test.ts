import { expect, test } from 'vitest'
import { rendererLocation, resolveWebTarget, SECURE_WEB_PREFERENCES } from './window.ts'

test('uses the dev URL when BRASKIT_WEB_URL is set', () => {
  expect(
    resolveWebTarget({ BRASKIT_WEB_URL: 'http://127.0.0.1:5173' }, '/app/web/index.html'),
  ).toEqual({ kind: 'url', url: 'http://127.0.0.1:5173' })
})

test('falls back to the built web UI', () => {
  expect(resolveWebTarget({ BRASKIT_WEB_URL: '' }, '/app/web/index.html')).toEqual({
    kind: 'file',
    path: '/app/web/index.html',
  })
  expect(resolveWebTarget({}, '/app/web/index.html')).toEqual({
    kind: 'file',
    path: '/app/web/index.html',
  })
})

test('passes the server URL as a query parameter', () => {
  expect(
    rendererLocation({ kind: 'url', url: 'http://127.0.0.1:5173' }, 'ws://127.0.0.1:5000/ws'),
  ).toEqual({ url: 'http://127.0.0.1:5173/?server=ws%3A%2F%2F127.0.0.1%3A5000%2Fws' })
  expect(
    rendererLocation({ kind: 'file', path: '/app/web/index.html' }, 'ws://127.0.0.1:5000/ws'),
  ).toEqual({ file: '/app/web/index.html', query: { server: 'ws://127.0.0.1:5000/ws' } })
})

test('web preferences stay locked down', () => {
  expect(SECURE_WEB_PREFERENCES).toEqual({
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
  })
})
