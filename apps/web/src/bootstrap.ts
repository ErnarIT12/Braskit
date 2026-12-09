import { createClientSession, type ClientSession } from '@braskit/client-core'
import type { BraskitBridge, Clock, Timers } from '@braskit/contracts'
import { createI18n, detectLanguage, type i18n } from '@braskit/i18n'
import {
  createDebouncedWriter,
  createSettingsStore,
  parseSettings,
  type ClientStorage,
  type Platform,
} from '@braskit/workbench'
import { applyAppearance } from '@braskit/workbench/react'
import type { AppNotice } from './Notices.tsx'
import { createEndpointResolver } from './endpoint.ts'
import { createBridgeStorage } from './storage/bridge.ts'
import { createIndexedDbStorage } from './storage/indexeddb.ts'
import { browserWebSocket } from './websocket.ts'

export type Bootstrapped = {
  session: ClientSession
  storage: ClientStorage
  settings: ReturnType<typeof createSettingsStore>
  i18n: i18n
  platform: Platform
  /** Things that went wrong before the first render, for the user to see. */
  notices: AppNotice[]
  /**
   * Stops the session, writes what is pending and closes the storage; the page itself never needs
   * it.
   */
  dispose(): void
}

/** Timers of a window, looked up at each call. */
export function windowTimers(win: Window): Timers {
  return {
    setTimeout: (callback, ms) => win.setTimeout(callback, ms),
    clearTimeout: (handle) => win.clearTimeout(handle as number),
  }
}

export const browserClock: Clock = { now: () => Date.now() }

/** The platform of the bridge, else a guess from what the browser reports. */
function detectPlatform(win: Window, bridge: BraskitBridge | undefined): Platform {
  if (bridge) return bridge.platform
  const { navigator } = win
  const hinted = (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform
  const name = (hinted || navigator.platform || '').toLowerCase()
  if (name.includes('mac')) return 'mac'
  if (name.includes('win')) return 'windows'
  return 'linux'
}

/** Storage of a page that is not allowed to use it throws instead of returning null. */
function safeSessionStorage(win: Window): Storage | undefined {
  try {
    return win.sessionStorage
  } catch {
    return undefined
  }
}

const SETTINGS_WRITE_DELAY_MS = 50

export async function bootstrap(env: {
  window: Window
  bridge?: BraskitBridge
}): Promise<Bootstrapped> {
  const { window: win, bridge } = env
  const platform = detectPlatform(win, bridge)
  let storage: ClientStorage
  let closeStorage = async () => {}
  if (bridge) storage = createBridgeStorage(bridge)
  else {
    const database = createIndexedDbStorage()
    storage = database
    closeStorage = () => database.close()
  }
  const timers = windowTimers(win)

  const notices: AppNotice[] = []
  let saved: unknown
  try {
    const read = await storage.get('settings')
    if (read.kind === 'value') saved = read.value
    // The storage has already kept a copy of a file it could not read.
    else if (read.kind === 'corrupt')
      notices.push({ kind: 'settings_restore_failed', detail: 'corrupt' })
  } catch (error) {
    console.error('Cannot read the settings', error)
    notices.push({ kind: 'settings_restore_failed', detail: 'unreadable' })
  }
  const initial = parseSettings(saved)

  const language = initial.language ?? detectLanguage(win.navigator.languages)
  const i18n = createI18n(language)
  applyAppearance(
    win.document,
    initial,
    language,
    win.matchMedia('(prefers-color-scheme: dark)').matches,
  )

  const writer = createDebouncedWriter(storage, 'settings', {
    delayMs: SETTINGS_WRITE_DELAY_MS,
    timers,
    onError: (error) => console.error('Cannot save the settings', error),
  })
  const settings = createSettingsStore(initial, writer)
  // A page that closes within the delay would lose the change.
  const flush = () =>
    writer.flush().catch((error: unknown) => console.error('Cannot save the settings', error))
  const onPageHide = () => void flush()
  win.addEventListener('pagehide', onPageHide)

  const { pathname, search } = win.location
  const session = createClientSession({
    endpoint: createEndpointResolver({
      bridge,
      location: win.location,
      sessionStorage: safeSessionStorage(win),
      replaceHash: () => win.history.replaceState(win.history.state, '', pathname + search),
      envUrl: import.meta.env.VITE_BRASKIT_SERVER_URL,
    }),
    WebSocket: browserWebSocket,
    timers,
    clock: browserClock,
    random: () => Math.random(),
    newId: () => win.crypto.randomUUID(),
    client: { name: 'braskit-web', version: __BRASKIT_WEB_VERSION__ },
  })

  let disposed = false
  return {
    session,
    storage,
    settings,
    i18n,
    platform,
    notices,
    dispose() {
      if (disposed) return
      disposed = true
      win.removeEventListener('pagehide', onPageHide)
      session.dispose()
      // The connection to the database stays open until the last write has gone through.
      void flush().then(closeStorage)
    },
  }
}
