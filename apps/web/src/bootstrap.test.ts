import type { BraskitBridge, StorageRead } from '@braskit/contracts'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { bootstrap } from './bootstrap.ts'
import { createIndexedDbStorage } from './storage/indexeddb.ts'

type Started = Awaited<ReturnType<typeof bootstrap>>
let started: Started | undefined

beforeEach(() => {
  // A new database for every test.
  vi.stubGlobal('indexedDB', new IDBFactory())
})
afterEach(() => {
  started?.dispose()
  started = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.density
  document.documentElement.lang = ''
  window.sessionStorage.clear()
})

function fakeBridge(
  stored: Record<string, StorageRead> = {},
  platform: BraskitBridge['platform'] = 'windows',
) {
  const writes: Array<[string, unknown]> = []
  const bridge: BraskitBridge = {
    version: 1,
    platform,
    // The server never answers: the session stays connecting and opens no socket.
    connection: vi.fn(() => new Promise<never>(() => {})),
    storage: {
      get: vi.fn(async (key: string) => stored[key] ?? { kind: 'missing' as const }),
      set: vi.fn(async (key: string, value: unknown) => void writes.push([key, value])),
    },
    dialog: { pickFolder: async () => null },
  }
  return { bridge, writes }
}

async function start(bridge?: BraskitBridge): Promise<Started> {
  started = await bootstrap({ window, ...(bridge ? { bridge } : {}) })
  return started
}

test('prefers the language of the settings over the one of the system', async () => {
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-US'])
  const { bridge } = fakeBridge({ settings: { kind: 'value', value: { language: 'ru' } } })
  const { i18n, settings } = await start(bridge)
  expect(i18n.language).toBe('ru')
  expect(settings.getState().language).toBe('ru')
  expect(document.documentElement.lang).toBe('ru')
})

test('follows the language of the system when the settings have none', async () => {
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['ru-RU', 'en'])
  const { i18n } = await start()
  expect(i18n.language).toBe('ru')
})

test('applies the saved theme and density before anything renders', async () => {
  const { bridge } = fakeBridge({
    settings: { kind: 'value', value: { theme: 'light', density: 'compact' } },
  })
  await start(bridge)
  expect(document.documentElement.dataset.theme).toBe('light')
  expect(document.documentElement.dataset.density).toBe('compact')
})

test('starts with the defaults and no notice when there are no settings yet', async () => {
  const { bridge } = fakeBridge()
  const { settings, notices } = await start(bridge)
  expect(settings.getState()).toMatchObject({ theme: 'system', density: 'comfortable' })
  expect(notices).toEqual([])
})

test('starts with the defaults and a notice when the settings are corrupt', async () => {
  const { bridge } = fakeBridge({ settings: { kind: 'corrupt' } })
  const { settings, notices } = await start(bridge)
  expect(settings.getState()).toMatchObject({ theme: 'system', language: null })
  expect(notices).toEqual([{ kind: 'settings_restore_failed', detail: 'corrupt' }])
})

test('keeps the fields that can be read when one setting is wrong', async () => {
  const { bridge } = fakeBridge({
    settings: { kind: 'value', value: { theme: 'neon', density: 'compact' } },
  })
  const { settings } = await start(bridge)
  expect(settings.getState()).toMatchObject({ theme: 'system', density: 'compact' })
})

test('starts with the defaults and a notice when the storage cannot be read', async () => {
  const { bridge } = fakeBridge()
  vi.mocked(bridge.storage.get).mockRejectedValue(new Error('disk gone'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { settings, notices } = await start(bridge)
  expect(settings.getState().theme).toBe('system')
  expect(notices).toEqual([{ kind: 'settings_restore_failed', detail: 'unreadable' }])
})

test('takes the platform from the bridge, else from the browser', async () => {
  expect((await start(fakeBridge({}, 'mac').bridge)).platform).toBe('mac')
  started?.dispose()
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32')
  expect((await start()).platform).toBe('windows')
  started?.dispose()
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
  expect((await start()).platform).toBe('mac')
  started?.dispose()
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
  expect((await start()).platform).toBe('linux')
})

test('keeps client state in the bridge in the desktop app and in IndexedDB in a browser', async () => {
  const { bridge } = fakeBridge()
  const desktop = await start(bridge)
  await desktop.storage.set('presets', [])
  expect(bridge.storage.set).toHaveBeenCalledWith('presets', [])
  desktop.dispose()

  const browser = await start()
  await browser.storage.set('presets', ['x'])
  expect(await browser.storage.get('presets')).toEqual({ kind: 'value', value: ['x'] })
})

test('writes a settings change 50 ms later, and a closing page does not wait', async () => {
  vi.useFakeTimers()
  const { bridge, writes } = fakeBridge()
  const { settings } = await start(bridge)
  settings.update({ theme: 'dark' })
  expect(writes).toEqual([])
  await vi.advanceTimersByTimeAsync(49)
  expect(writes).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toEqual(['settings', expect.objectContaining({ theme: 'dark' })])

  settings.update({ density: 'compact' })
  window.dispatchEvent(new Event('pagehide'))
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(['settings', expect.objectContaining({ density: 'compact' })])
  await vi.advanceTimersByTimeAsync(100)
  expect(writes).toHaveLength(2)
})

test('creates a session that asks the bridge for the server', async () => {
  const { bridge } = fakeBridge()
  const { session } = await start(bridge)
  expect(session.connection.getState()).toMatchObject({ status: 'connecting' })
  expect(bridge.connection).toHaveBeenCalledWith({ refresh: false })
})

test('dispose stops the session, writes what is pending and removes the pagehide listener', async () => {
  vi.useFakeTimers()
  const { bridge, writes } = fakeBridge()
  const result = await start(bridge)
  result.settings.update({ theme: 'dark' })
  result.dispose()
  await vi.advanceTimersByTimeAsync(0)
  expect(result.session.connection.getState().status).toBe('disposed')
  expect(writes).toHaveLength(1)

  // A page that is hidden now would write at once if the listener were still there. The change
  // has to wait for its own 50 ms instead.
  result.settings.update({ density: 'compact' })
  window.dispatchEvent(new Event('pagehide'))
  await vi.advanceTimersByTimeAsync(49)
  expect(writes).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(writes).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(0)
})

test('dispose writes the pending settings, then closes the IndexedDB connection', async () => {
  const real = new IDBFactory()
  const connections: IDBDatabase[] = []
  vi.stubGlobal('indexedDB', {
    open(name: string, version?: number) {
      const request = real.open(name, version)
      request.addEventListener('success', () => connections.push(request.result))
      return request
    },
  })
  const result = await start()
  // Reading the settings at startup has opened the connection.
  expect(connections).toHaveLength(1)
  result.settings.update({ theme: 'dark' })
  result.dispose()

  const [database] = connections
  await vi.waitFor(() => expect(() => database!.transaction('kv')).toThrow())
  expect(await createIndexedDbStorage({ indexedDB: real }).get('settings')).toEqual({
    kind: 'value',
    value: expect.objectContaining({ theme: 'dark' }),
  })
})
