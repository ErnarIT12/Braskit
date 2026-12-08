import { expect, test } from 'vitest'
import {
  isAllowedNavigation,
  rendererLocation,
  resolveWebTarget,
  SECURE_WEB_PREFERENCES,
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

test('passes the server URL as a query parameter', () => {
  expect(
    rendererLocation({ kind: 'url', url: 'http://127.0.0.1:5173' }, 'ws://127.0.0.1:5000/ws'),
  ).toBe('http://127.0.0.1:5173/?server=ws%3A%2F%2F127.0.0.1%3A5000%2Fws')
  expect(rendererLocation(app, 'ws://127.0.0.1:5000/ws')).toBe(
    'braskit://app/index.html?server=ws%3A%2F%2F127.0.0.1%3A5000%2Fws',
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
