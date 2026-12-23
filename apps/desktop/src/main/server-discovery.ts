import type { OwnedDesktopProjects } from '@braskit/server/desktop-project-control'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  decodeServerMessage,
  parseServerInfo,
  PROTOCOL_VERSION,
  SERVER_INFO_FILE,
  WS_PATH,
  type ClientHello,
  type Endpoint,
  type ServerInfo,
} from '@braskit/contracts'
import type { App } from 'electron'
import type { ServerProcess } from './server-process.ts'

const PROBE_TIMEOUT_MS = 2000
const STOPPING = 'Server manager is stopping'
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]']

/**
 * The only kind of address the app connects to or hands to the interface: the server of this
 * computer, where it publishes itself. A server.json comes from a file, so it is not trusted
 * with a token before this has passed.
 */
export function isLoopbackWsUrl(value: string): boolean {
  const url = URL.parse(value)
  return (
    url?.protocol === 'ws:' &&
    LOOPBACK_HOSTS.includes(url.hostname) &&
    url.pathname === WS_PATH &&
    !url.username &&
    !url.password &&
    // An empty fragment is not in url.hash.
    !url.href.includes('#')
  )
}

export type ServerManager = {
  /** Only an actually owned and explicitly prepared bundled child can supply this. */
  ownedDesktopProjects?(): OwnedDesktopProjects | undefined
  /** The address of a server that can be used, starting one if there is none. */
  ensure(options?: { refresh?: boolean }): Promise<Endpoint>
  /** Stops the server this manager started. A server found running is left alone. */
  stopOwned(): Promise<void>
}

export function createServerManager(deps: {
  home: string
  spawn(): Promise<ServerProcess>
  probe(endpoint: Endpoint, timeoutMs: number): Promise<boolean>
  readInfo(home: string): Promise<ServerInfo | null>
}): ServerManager {
  let owned: ServerProcess | undefined
  let foreign: Endpoint | undefined
  let pending: Promise<Endpoint> | undefined
  let stopping: Promise<void> | undefined

  const endpointOf = ({ wsUrl, token }: Endpoint): Endpoint => ({ wsUrl, token })

  async function discover(): Promise<Endpoint> {
    const info = await deps.readInfo(deps.home)
    // Asked to stop while reading: probing a dead server would only delay the exit.
    if (stopping) throw new Error(STOPPING)
    if (
      info &&
      isLoopbackWsUrl(info.wsUrl) &&
      (await deps.probe(endpointOf(info), PROBE_TIMEOUT_MS))
    ) {
      foreign = endpointOf(info)
      return foreign
    }
    // Asked to stop while looking: a server started now would outlive the app.
    if (stopping) throw new Error(STOPPING)
    const started = await deps.spawn()
    owned = started
    void started.exited.then(() => {
      if (owned === started) owned = undefined
    })
    return endpointOf(started.ready)
  }

  return {
    ownedDesktopProjects() {
      const projects = stopping ? undefined : owned?.desktopProjects
      return projects?.ready() ? projects : undefined
    },
    async ensure({ refresh = false } = {}) {
      // Neither the address of a server on its way out nor a replacement for it.
      if (stopping) throw new Error(STOPPING)
      // A running process keeps its port and token, so there is nothing to check again.
      if (owned) return endpointOf(owned.ready)
      // Forgotten first, so that later callers wait for this check.
      if (refresh) foreign = undefined
      if (foreign) return foreign
      return (pending ??= discover().finally(() => {
        pending = undefined
      }))
    },
    stopOwned() {
      return (stopping ??= (async () => {
        // A server that is still starting must not outlive the app. A failed start left nothing.
        await pending?.catch(() => {})
        const target = owned
        owned = undefined
        await target?.stop()
      })())
    },
  }
}

/**
 * Electron does not wait for promises, so quitting is cancelled and asked for again once
 * shutDown() is done. It returns undefined while there is nothing to shut down.
 */
export function holdQuit(
  app: Pick<App, 'on' | 'quit'>,
  shutDown: () => Promise<unknown> | undefined,
): void {
  let pending: Promise<unknown> | undefined
  let done = false
  app.on('will-quit', (event) => {
    if (done) return
    if (!pending) {
      pending = shutDown()
      if (!pending) return
      // Not at once: Electron ignores quit() while it is still handling this event, and with
      // nothing to wait for the promise settles before that handling is over.
      const quit = () =>
        setImmediate(() => {
          done = true
          app.quit()
        })
      void pending.then(quit, quit)
    }
    event.preventDefault()
  })
}

export async function readServerInfo(home: string): Promise<ServerInfo | null> {
  try {
    const info = parseServerInfo(await readFile(join(home, SERVER_INFO_FILE), 'utf8'))
    return info && isLoopbackWsUrl(info.wsUrl) ? info : null
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

/** A server counts as running when it welcomes our token. */
export function createProbe(
  clientVersion: string,
  WebSocketImpl: typeof WebSocket = WebSocket,
): (endpoint: Endpoint, timeoutMs: number) => Promise<boolean> {
  return ({ wsUrl, token }, timeoutMs) =>
    new Promise((resolve) => {
      // Before anything is opened, let alone sent.
      if (!isLoopbackWsUrl(wsUrl)) {
        resolve(false)
        return
      }
      let socket: WebSocket
      try {
        socket = new WebSocketImpl(wsUrl)
      } catch {
        resolve(false)
        return
      }
      const timeout = setTimeout(() => settle(false), timeoutMs)
      let settled = false
      function settle(welcomed: boolean) {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null
        socket.close()
        resolve(welcomed)
      }
      socket.onopen = () => {
        const hello: ClientHello = {
          type: 'hello',
          token,
          protocol: PROTOCOL_VERSION,
          client: { name: 'braskit-desktop', version: clientVersion },
        }
        try {
          socket.send(JSON.stringify(hello))
        } catch {
          settle(false)
        }
      }
      socket.onmessage = ({ data }) =>
        settle(typeof data === 'string' && decodeServerMessage(data)?.type === 'welcome')
      socket.onerror = () => settle(false)
      socket.onclose = () => settle(false)
    })
}
