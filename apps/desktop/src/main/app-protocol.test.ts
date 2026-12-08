import { join, posix, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Net, Protocol } from 'electron'
import { describe, expect, test, vi } from 'vitest'
import {
  APP_SCHEME,
  handleAppProtocol,
  isAppUrl,
  registerAppScheme,
  resolveAppFile,
} from './app-protocol.ts'

describe.each([
  { platform: 'win32', paths: win32, dist: 'C:\\Braskit app \u0442\u0435\u0441\u0442\\web\\dist' },
  { platform: 'linux', paths: posix, dist: '/opt/Braskit app \u0442\u0435\u0441\u0442/web/dist' },
] as const)('resolveAppFile on $platform', ({ platform, paths, dist }) => {
  const file = (url: string) => resolveAppFile(dist, url, platform)

  test.each([
    ['braskit://app/', ['index.html']],
    ['braskit://app', ['index.html']],
    ['braskit://app/assets/a.js', ['assets', 'a.js']],
    ['braskit://app/popout.html', ['popout.html']],
    ['braskit://app/index.html?x#y', ['index.html']],
    ['braskit://app/?server=../secret#token=..', ['index.html']],
    ['braskit://APP/index.html', ['index.html']],
    ['braskit://app/my%20file.js', ['my file.js']],
    ['braskit://app//etc/passwd', ['etc', 'passwd']],
    // The URL parser collapses these itself, so they never leave the directory.
    ['braskit://app/../secret', ['secret']],
    ['braskit://app/%2e%2e/secret', ['secret']],
  ])('maps %s into the directory', (url, segments) => {
    expect(file(url)).toBe(paths.join(dist, ...segments))
  })

  test.each([
    'braskit://app/assets/..%2f..%2fsecret',
    'braskit://app/..%2fdist-evil/x',
    'braskit://app/assets%2f.%2fa.js',
    'braskit://app/%5c..%5csecret',
    'braskit://app/C:/Windows/win.ini',
    'braskit://app/a.js%3Astream',
    'braskit://evil/index.html',
    'braskit://app:8080/',
    'braskit://u@app/',
    'braskit://app/%00',
    'braskit://app/%E0%A4%A',
    'file:///index.html',
    'not a url',
  ])('rejects %s', (url) => {
    expect(file(url)).toBeNull()
  })

  // Windows drops trailing dots and spaces, which would give one file several names.
  test.each([
    ['index.html.', ['index.html.']],
    ['index.html%20', ['index.html ']],
    ['assets./a.js', ['assets.', 'a.js']],
    ['assets%20/a.js', ['assets ', 'a.js']],
  ])('serves %s only where it is not an alias', (path, segments) => {
    const expected = platform === 'win32' ? null : paths.join(dist, ...segments)
    expect(file(`braskit://app/${path}`)).toBe(expected)
  })
})

test.each([
  ['braskit://app/x', true],
  ['braskit://APP/x', true],
  ['BRASKIT://app/x', true],
  ['braskit://app:1/', false],
  ['braskit://u:p@app/', false],
  ['braskit://:p@app/', false],
  ['braskit://evil/', false],
  ['braskit://app.evil/', false],
  ['braskit:app', false],
  ['https://app/', false],
])('recognizes %s as an app URL: %s', (url, expected) => {
  expect(isAppUrl(new URL(url))).toBe(expected)
})

test('registers a standard and secure scheme that supports fetch', () => {
  const registerSchemesAsPrivileged = vi.fn()
  registerAppScheme({ registerSchemesAsPrivileged })
  expect(APP_SCHEME).toBe('braskit')
  expect(registerSchemesAsPrivileged.mock.calls).toEqual([
    [[{ scheme: 'braskit', privileges: { standard: true, secure: true, supportFetchAPI: true } }]],
  ])
})

const dist = resolve('/Braskit app \u0442\u0435\u0441\u0442/web/dist')

function serve(fetch: (url: string) => Promise<Response>) {
  const handlers = new Map<string, (request: Request) => Response | Promise<Response>>()
  const protocol = {
    handle: (scheme: string, handler: (request: Request) => Response | Promise<Response>) => {
      handlers.set(scheme, handler)
    },
  }
  const net = { fetch: vi.fn(fetch) }
  handleAppProtocol(
    {
      protocol: protocol as unknown as Pick<Protocol, 'handle'>,
      net: net as unknown as Pick<Net, 'fetch'>,
    },
    dist,
  )
  const request = async (url: string) => {
    const handler = handlers.get('braskit')
    if (!handler) throw new Error('The scheme has no handler')
    return handler(new Request(url))
  }
  return { fetch: net.fetch, request }
}

test('serves files from the directory over the app scheme', async () => {
  const page = new Response('page')
  const { fetch, request } = serve(async () => page)
  expect(await request('braskit://app/')).toBe(page)
  expect(fetch.mock.calls).toEqual([[pathToFileURL(join(dist, 'index.html')).href]])
})

test('answers 404 for a foreign host without reading anything', async () => {
  const { fetch, request } = serve(async () => new Response('page'))
  expect((await request('braskit://evil/')).status).toBe(404)
  expect(fetch).not.toHaveBeenCalled()
})

test('answers 404 when the file cannot be read', async () => {
  const { request } = serve(async () => {
    throw new Error('net::ERR_FILE_NOT_FOUND')
  })
  expect((await request('braskit://app/missing.js')).status).toBe(404)
})
