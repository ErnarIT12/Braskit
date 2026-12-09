import type { BraskitBridge, Endpoint } from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import { createEndpointResolver } from './endpoint.ts'

const token = 'a-_9'.repeat(11).slice(0, 43)
const url = 'ws://127.0.0.1:47821/ws'
const first = { attempt: 1, refresh: false }
const MISSING =
  'Missing access token: open Braskit from the desktop app or the link printed by the server'

function fakeStorage(entries: [string, string][] = []) {
  const values = new Map(entries)
  return {
    values,
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void values.set(key, value)),
  }
}

function browser(
  location: { search?: string; hash?: string },
  extra: {
    sessionStorage?: ReturnType<typeof fakeStorage>
    envUrl?: string
    replaceHash?: () => void
  } = {},
) {
  const sessionStorage = extra.sessionStorage ?? fakeStorage()
  const replaceHash = extra.replaceHash ?? vi.fn()
  const resolve = createEndpointResolver({
    location: { search: location.search ?? '', hash: location.hash ?? '' },
    sessionStorage,
    replaceHash,
    ...(extra.envUrl === undefined ? {} : { envUrl: extra.envUrl }),
  })
  return { resolve, sessionStorage, replaceHash }
}

test('takes the token from the fragment, keeps it for reloads and removes the fragment', async () => {
  const { resolve, sessionStorage, replaceHash } = browser(
    { hash: '#token=' + token },
    { sessionStorage: fakeStorage([['braskit.token', 'stale']]) },
  )
  await expect(resolve(first)).resolves.toEqual({ wsUrl: url, token })
  expect([...sessionStorage.values]).toEqual([['braskit.token', token]])
  expect(replaceHash).toHaveBeenCalledTimes(1)
})

test.each(['', '#', '#token=', '#section'])(
  'falls back to the stored token for "%s"',
  async (hash) => {
    const { resolve, sessionStorage, replaceHash } = browser(
      { hash },
      { sessionStorage: fakeStorage([['braskit.token', token]]) },
    )
    await expect(resolve(first)).resolves.toEqual({ wsUrl: url, token })
    expect([...sessionStorage.values]).toEqual([['braskit.token', token]])
    // Only a fragment with a token is the endpoint's business.
    expect(replaceHash).toHaveBeenCalledTimes(hash === '#token=' ? 1 : 0)
  },
)

test('asks for a token when there is none', async () => {
  await expect(browser({}).resolve(first)).rejects.toThrow(MISSING)
})

test('keeps the token in memory when the page has no session storage', async () => {
  // Like the real address bar: the fragment is gone once the endpoint has asked for its removal.
  const location = { search: '', hash: '#token=' + token }
  const resolve = createEndpointResolver({
    location,
    replaceHash: () => {
      location.hash = ''
    },
  })
  await expect(resolve(first)).resolves.toEqual({ wsUrl: url, token })
  await expect(resolve({ attempt: 2, refresh: true })).resolves.toEqual({ wsUrl: url, token })
})

test('uses the default, the environment or the query address, the query first', async () => {
  const stored = { sessionStorage: fakeStorage([['braskit.token', token]]) }
  const envUrl = 'ws://localhost:1/ws'
  await expect(browser({}, { ...stored, envUrl }).resolve(first)).resolves.toMatchObject({
    wsUrl: envUrl,
  })
  await expect(
    browser({ search: '?server=ws://[::1]:2/ws' }, { ...stored, envUrl }).resolve(first),
  ).resolves.toMatchObject({ wsUrl: 'ws://[::1]:2/ws' })
  await expect(
    browser({ search: '?server=' }, { ...stored, envUrl: '' }).resolve(first),
  ).resolves.toMatchObject({ wsUrl: url })
})

test('canonicalizes the scheme and the host', async () => {
  const stored = { sessionStorage: fakeStorage([['braskit.token', token]]) }
  await expect(
    browser({}, { ...stored, envUrl: 'WS://LOCALHOST:47821/ws' }).resolve(first),
  ).resolves.toMatchObject({ wsUrl: 'ws://localhost:47821/ws' })
})

test('allows a query on the websocket path', async () => {
  const wsUrl = 'ws://localhost/ws?client=web'
  const search = new URLSearchParams({ server: wsUrl }).toString()
  const stored = { sessionStorage: fakeStorage([['braskit.token', token]]) }
  await expect(browser({ search }, stored).resolve(first)).resolves.toMatchObject({ wsUrl })
})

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
])('rejects %s', async (envUrl) => {
  const stored = { sessionStorage: fakeStorage([['braskit.token', token]]) }
  await expect(browser({}, { ...stored, envUrl }).resolve(first)).rejects.toThrow(
    'Refusing non-loopback server URL: ' + envUrl,
  )
})

test('refuses a foreign server before the token is read or stored', async () => {
  const sessionStorage = fakeStorage([['braskit.token', token]])
  const { resolve } = browser(
    { search: '?server=ws://evil.example/ws', hash: '#token=' + token },
    { sessionStorage },
  )
  await expect(resolve(first)).rejects.toThrow(
    'Refusing non-loopback server URL: ws://evil.example/ws',
  )
  expect(sessionStorage.setItem).not.toHaveBeenCalled()
  expect(sessionStorage.getItem).not.toHaveBeenCalled()
})

test('removes a fragment with a token even when the server is refused', async () => {
  const { resolve, replaceHash } = browser({
    search: '?server=ws://evil.example/ws',
    hash: '#token=' + token,
  })
  await expect(resolve(first)).rejects.toThrow('Refusing')
  expect(replaceHash).toHaveBeenCalledTimes(1)
})

const bridged: Endpoint = { wsUrl: 'ws://127.0.0.1:5000/ws', token: 'b'.repeat(43) }

function bridgeOf(connection: BraskitBridge['connection']): BraskitBridge {
  return {
    version: 1,
    platform: 'windows',
    connection,
    storage: { get: async () => ({ kind: 'missing' }), set: async () => {} },
    dialog: { pickFolder: async () => null },
  }
}

test('takes the address and the token from the desktop bridge, not from the page', async () => {
  const sessionStorage = fakeStorage([['braskit.token', token]])
  const connection = vi.fn(async () => bridged)
  const replaceHash = vi.fn()
  const resolve = createEndpointResolver({
    bridge: bridgeOf(connection),
    location: { search: '?server=ws://localhost:1/ws', hash: '#token=' + token },
    sessionStorage,
    replaceHash,
    envUrl: url,
  })
  await expect(resolve(first)).resolves.toEqual(bridged)
  expect(sessionStorage.getItem).not.toHaveBeenCalled()
  expect(sessionStorage.setItem).not.toHaveBeenCalled()
  expect(replaceHash).not.toHaveBeenCalled()
})

test.each([false, true])('passes refresh=%s to the bridge as it is', async (refresh) => {
  const connection = vi.fn(async () => bridged)
  const resolve = createEndpointResolver({
    bridge: bridgeOf(connection),
    location: { search: '', hash: '' },
  })
  await resolve({ attempt: 3, refresh })
  expect(connection).toHaveBeenCalledExactlyOnceWith({ refresh })
})

test('asks the bridge again on every call, so that a restarted server is found', async () => {
  const second: Endpoint = { wsUrl: 'ws://127.0.0.1:5001/ws', token: 'c'.repeat(43) }
  const connection = vi
    .fn<BraskitBridge['connection']>()
    .mockResolvedValueOnce(bridged)
    .mockResolvedValueOnce(second)
  const resolve = createEndpointResolver({
    bridge: bridgeOf(connection),
    location: { search: '', hash: '' },
  })
  await expect(resolve({ attempt: 1, refresh: false })).resolves.toEqual(bridged)
  await expect(resolve({ attempt: 2, refresh: true })).resolves.toEqual(second)
  expect(connection.mock.calls).toEqual([[{ refresh: false }], [{ refresh: true }]])
})

test('refuses a foreign server from the bridge', async () => {
  const resolve = createEndpointResolver({
    bridge: bridgeOf(async () => ({ ...bridged, wsUrl: 'ws://evil.example/ws' })),
    location: { search: '', hash: '' },
  })
  await expect(resolve(first)).rejects.toThrow(
    'Refusing non-loopback server URL: ws://evil.example/ws',
  )
})

test('reports a desktop app that cannot provide a server without its internal detail', async () => {
  const resolve = createEndpointResolver({
    bridge: bridgeOf(async () => {
      throw new Error('internal detail')
    }),
    location: { search: '', hash: '' },
  })
  await expect(resolve(first)).rejects.toThrow('The desktop app could not provide a Braskit server')
  await expect(resolve(first)).rejects.not.toThrow('internal detail')
})

function brokenStorage() {
  const fail = () => {
    throw new DOMException('The quota has been exceeded', 'QuotaExceededError')
  }
  return { getItem: vi.fn(fail), setItem: vi.fn(fail) }
}

test('a session storage that throws does not cost the token', async () => {
  const location = { search: '', hash: '#token=' + token }
  const sessionStorage = brokenStorage()
  const resolve = createEndpointResolver({
    location,
    sessionStorage,
    replaceHash: () => {
      location.hash = ''
    },
  })
  await expect(resolve(first)).resolves.toEqual({ wsUrl: url, token })
  // The fragment is gone and the storage cannot be read: the copy in memory serves.
  await expect(resolve({ attempt: 2, refresh: true })).resolves.toEqual({ wsUrl: url, token })
  expect(sessionStorage.setItem).toHaveBeenCalledTimes(1)
})

test('a session storage that cannot be read is no better than an empty one', async () => {
  const resolve = createEndpointResolver({
    location: { search: '', hash: '' },
    sessionStorage: brokenStorage(),
  })
  await expect(resolve(first)).rejects.toThrow(MISSING)
})
