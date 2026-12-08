import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import {
  isAllowedNavigation,
  rendererLocation,
  resolveWebTarget,
  SECURE_WEB_PREFERENCES,
} from './window.ts'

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

test('allows navigation only inside the dev server origin', () => {
  const target = { kind: 'url', url: 'http://127.0.0.1:5173' } as const
  expect(isAllowedNavigation(target, 'http://127.0.0.1:5173/?server=x')).toBe(true)
  for (const url of [
    'http://127.0.0.1:5174/',
    'http://127.0.0.1.evil.example:5173/',
    'http://127.0.0.1:5173@evil.example/',
    'https://127.0.0.1:5173/',
    'file:///etc/passwd',
    'data:text/html,x',
    'not a url',
  ]) {
    expect(isAllowedNavigation(target, url), url).toBe(false)
  }
})

test('allows navigation only to the built page itself', () => {
  const index = resolve('/Braskit app \u0442\u0435\u0441\u0442/web/dist/index.html')
  const target = { kind: 'file', path: index } as const
  expect(isAllowedNavigation(target, `${pathToFileURL(index).href}?server=x`)).toBe(true)
  for (const url of [
    pathToFileURL(resolve(index, '../other.html')).href,
    'file://evil.example/share/index.html',
    'https://example.com/',
    'data:text/html,x',
    'not a url',
  ]) {
    expect(isAllowedNavigation(target, url), url).toBe(false)
  }
})

test('never treats opaque origins as the same origin', () => {
  const target = { kind: 'url', url: 'file:///app/index.html' } as const
  expect(isAllowedNavigation(target, 'data:text/html,x')).toBe(false)
})

test('rejects an invalid configured URL', () => {
  expect(isAllowedNavigation({ kind: 'url', url: 'invalid' }, 'https://example.com/')).toBe(false)
})

test('compares file paths without case on Windows', () => {
  const target = { kind: 'file', path: 'C:/Apps/Braskit/web/index.html' } as const
  expect(isAllowedNavigation(target, 'file:///c:/apps/braskit/web/INDEX.html', 'win32')).toBe(true)
})
