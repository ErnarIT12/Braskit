import { expect, test } from 'vitest'
import {
  isAllowedNavigation,
  redactToken,
  rendererUrl,
  resolveWebTarget,
  SECURE_WEB_PREFERENCES,
  serverArgs,
} from './window.ts'

const app = { kind: 'app', distDir: '/app/web/dist' } as const

test('uses the dev URL when BRASKIT_WEB_URL is set', () => {
  expect(resolveWebTarget({ BRASKIT_WEB_URL: 'http://127.0.0.1:5173' }, '/app/web/dist')).toEqual({
    kind: 'url',
    url: 'http://127.0.0.1:5173',
  })
})

test('falls back to the built web UI', () => {
  expect(resolveWebTarget({ BRASKIT_WEB_URL: '' }, '/app/web/dist')).toEqual(app)
  expect(resolveWebTarget({}, '/app/web/dist')).toEqual(app)
})

// The server address and the token reach the page through the preload bridge instead.
test.each([
  [app, 'braskit://app/index.html'],
  [{ kind: 'url', url: 'http://127.0.0.1:5173' } as const, 'http://127.0.0.1:5173/'],
])('opens the interface without connection details in its URL', (target, page) => {
  expect(rendererUrl(target)).toBe(page)
})

test('allows the origin of the dev server on the bundled server', () => {
  expect(serverArgs({ kind: 'url', url: 'http://127.0.0.1:5173/index.html?x=1' })).toEqual([
    '--allow-origin',
    'http://127.0.0.1:5173',
  ])
  // The server accepts the app scheme by itself.
  expect(serverArgs(app)).toEqual([])
  expect(serverArgs({ kind: 'url', url: 'invalid' })).toEqual([])
  expect(serverArgs({ kind: 'url', url: 'file:///app/index.html' })).toEqual([])
})

test('removes the token from error messages that quote the page URL', () => {
  const message = `ERR_FAILED (-2) loading 'braskit://app/index.html#token=${'secret-_'.repeat(5)}'`
  expect(redactToken(message)).toBe(
    "ERR_FAILED (-2) loading 'braskit://app/index.html#token=[redacted]'",
  )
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
    'braskit://app/index.html',
    'file:///etc/passwd',
    'data:text/html,x',
    'not a url',
  ]) {
    expect(isAllowedNavigation(target, url), url).toBe(false)
  }
})

test('allows navigation only inside the app scheme', () => {
  expect(isAllowedNavigation(app, 'braskit://app/index.html')).toBe(true)
  expect(isAllowedNavigation(app, 'braskit://app/index.html?server=x#token=y')).toBe(true)
  for (const url of [
    'braskit://evil/',
    'braskit://app:1/',
    'braskit://user@app/',
    'file:///x',
    'https://evil.example',
    'data:text/html,x',
    'not a url',
  ]) {
    expect(isAllowedNavigation(app, url), url).toBe(false)
  }
})

test('never treats opaque origins as the same origin', () => {
  const target = { kind: 'url', url: 'file:///app/index.html' } as const
  expect(isAllowedNavigation(target, 'data:text/html,x')).toBe(false)
})

test('rejects an invalid configured URL', () => {
  expect(isAllowedNavigation({ kind: 'url', url: 'invalid' }, 'https://example.com/')).toBe(false)
})
