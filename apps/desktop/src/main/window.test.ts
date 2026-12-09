import type { Session, WebContents } from 'electron'
import { expect, test, vi } from 'vitest'
import {
  attachPermissionHandlers,
  hardenWebContents,
  isAllowedNavigation,
  isPermissionAllowed,
  isPopoutUrl,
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

const devTarget = { kind: 'url', url: 'http://127.0.0.1:5173' } as const

test.each([
  [app, 'braskit://app/index.html'],
  [devTarget, 'http://127.0.0.1:5173/'],
])('grants only what the interface needs to its own page %#', (target, page) => {
  for (const permission of [
    'clipboard-sanitized-write',
    'loopback-network',
    'local-network-access',
  ]) {
    expect(isPermissionAllowed(permission, page, target), permission).toBe(true)
  }
  // Chromium checks window-management on every popout, and a refusal does not stop the window.
  for (const permission of [
    'media',
    'notifications',
    'geolocation',
    'local-network',
    'window-management',
    'clipboard-read',
  ]) {
    expect(isPermissionAllowed(permission, page, target), permission).toBe(false)
  }
})

test.each(['https://evil.example/', 'braskit://evil/', 'file:///x', ''])(
  'grants nothing to "%s"',
  (url) => {
    for (const permission of [
      'clipboard-sanitized-write',
      'loopback-network',
      'local-network-access',
    ]) {
      expect(isPermissionAllowed(permission, url, app), permission).toBe(false)
    }
  },
)

test('answers permission checks and requests alike, logging only the name of a refusal', () => {
  const setPermissionRequestHandler = vi.fn()
  const setPermissionCheckHandler = vi.fn()
  const log = vi.fn()
  attachPermissionHandlers(
    { setPermissionRequestHandler, setPermissionCheckHandler } as unknown as Session,
    app,
    log,
  )
  const request = setPermissionRequestHandler.mock.calls[0]![0]
  const check = setPermissionCheckHandler.mock.calls[0]![0]
  const page = { requestingUrl: 'braskit://app/index.html' }
  const foreign = { requestingUrl: 'https://evil.example/?secret=1' }

  const answer = vi.fn()
  request(null, 'clipboard-sanitized-write', answer, page)
  expect(answer).toHaveBeenLastCalledWith(true)
  expect(check(null, 'clipboard-sanitized-write', 'braskit://app', page)).toBe(true)
  expect(log).not.toHaveBeenCalled()

  request(null, 'media', answer, page)
  expect(answer).toHaveBeenLastCalledWith(false)
  expect(check(null, 'clipboard-sanitized-write', 'https://evil.example', foreign)).toBe(false)
  // A cross-origin frame has no requestingUrl at all.
  expect(check(null, 'loopback-network', 'braskit://app', {})).toBe(false)
  expect(log.mock.calls).toEqual([
    ['Denied permission: media'],
    ['Denied permission: clipboard-sanitized-write'],
    ['Denied permission: loopback-network'],
  ])
})

test.each([
  [app, 'braskit://app/popout.html', true],
  [app, 'braskit://app/popout.html?x=1#y', false],
  [app, 'braskit://app/index.html', false],
  [app, 'braskit://app/popout.html/x', false],
  [app, 'braskit://app/assets/popout.html', false],
  [app, 'braskit://evil/popout.html', false],
  [app, 'https://evil.example/popout.html', false],
  [app, 'about:blank', false],
  [devTarget, 'http://127.0.0.1:5173/popout.html', true],
  [devTarget, 'http://127.0.0.1:5174/popout.html', false],
  [devTarget, 'braskit://app/popout.html', false],
] as const)('recognises the popout page %o %s', (target, url, expected) => {
  expect(isPopoutUrl(target, url)).toBe(expected)
})

test.each([
  [app, 'braskit://app/popout.html?'],
  [app, 'braskit://app/popout.html#'],
  [app, 'braskit://app/popout.html?x'],
  [app, 'braskit://app/popout.html#x'],
  [app, 'braskit://app/popout.html?#'],
  [devTarget, 'http://127.0.0.1:5173/popout.html?'],
  [devTarget, 'http://127.0.0.1:5173/popout.html#'],
  [devTarget, 'http://127.0.0.1:5173/popout.html?server=x#token=y'],
] as const)('opens the popout page only without a query or a fragment %o %s', (target, url) => {
  // Still a page of the interface, so the window itself may stay on it.
  expect(isAllowedNavigation(target, url)).toBe(true)
  expect(isPopoutUrl(target, url)).toBe(false)
})

test('locks down navigation, new windows and webviews of any web contents', () => {
  const listeners = new Map<string, (event: unknown) => void>()
  const setWindowOpenHandler = vi.fn()
  hardenWebContents(
    {
      on: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
      setWindowOpenHandler,
    } as unknown as WebContents,
    app,
  )
  const navigate = (url: string) => {
    const event = { url, preventDefault: vi.fn() }
    listeners.get('will-navigate')!(event)
    return event.preventDefault.mock.calls.length === 0
  }
  expect(navigate('braskit://app/index.html')).toBe(true)
  expect(navigate('https://evil.example/')).toBe(false)
  expect(setWindowOpenHandler.mock.calls[0]![0]({ url: 'braskit://app/' })).toEqual({
    action: 'deny',
  })
  const attach = { preventDefault: vi.fn() }
  listeners.get('will-attach-webview')!(attach)
  expect(attach.preventDefault).toHaveBeenCalled()
})
