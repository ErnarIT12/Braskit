import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PROTOCOL_VERSION,
  SERVER_INFO_FILE,
  type Endpoint,
  type ServerInfo,
} from '@braskit/contracts'
import { HOME_MARKER_FILE } from '@braskit/server/home'
import { startServer } from '@braskit/server/server'
import type { App } from 'electron'
import { afterEach, expect, test, vi } from 'vitest'
import { createProbe, createServerManager, holdQuit, readServerInfo } from './server-discovery.ts'
import type { ServerProcess } from './server-process.ts'

const temporary: string[] = []
afterEach(async () => {
  for (const dir of temporary.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function temporaryDir() {
  const dir = await mkdtemp(join(tmpdir(), 'braskit-discovery-'))
  temporary.push(dir)
  return dir
}

const token = (name: string) => name.padEnd(43, 'x')

function info(port: number, name = 'foreign'): ServerInfo {
  return {
    version: 1,
    instanceId: name,
    pid: 100,
    port,
    httpUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    protocol: PROTOCOL_VERSION,
    token: token(name),
    serverVersion: '0.0.0',
    startedAt: '2026-01-01T00:00:00.000Z',
  }
}

function fakeProcess(port: number) {
  const { promise: exited, resolve: exit } = Promise.withResolvers<void>()
  const { wsUrl, httpUrl, protocol, pid } = info(port)
  const process: ServerProcess = {
    ready: { wsUrl, httpUrl, protocol, pid, port, token: token(`owned-${port}`) },
    pid,
    stop: vi.fn(async () => exit()),
    exited,
  }
  return { process, exit }
}

const endpointOf = ({ ready: { wsUrl, token } }: ServerProcess): Endpoint => ({ wsUrl, token })

// The world as the manager sees it: what server.json says and which servers answer.
function fakeWorld(published: ServerInfo | null = null) {
  const world = {
    published,
    alive: new Set(published ? [published.token] : []),
    spawned: [] as ReturnType<typeof fakeProcess>[],
  }
  const deps = {
    home: 'home',
    spawn: vi.fn(async () => {
      const next = fakeProcess(5000 + world.spawned.length)
      world.spawned.push(next)
      return next.process
    }),
    probe: vi.fn(async (endpoint: Endpoint, _timeoutMs: number) => world.alive.has(endpoint.token)),
    readInfo: vi.fn(async (_home: string) => world.published),
  }
  return { world, deps, manager: createServerManager(deps) }
}

test('starts a server when there is no server.json', async () => {
  const { world, deps, manager } = fakeWorld()
  const endpoint = await manager.ensure()
  expect(endpoint).toEqual(endpointOf(world.spawned[0]!.process))
  expect(deps.readInfo).toHaveBeenCalledWith('home')
  expect(deps.probe).not.toHaveBeenCalled()
})

test('attaches to a running server and never stops it', async () => {
  const published = info(4000)
  const { deps, manager } = fakeWorld(published)
  const endpoint = { wsUrl: published.wsUrl, token: published.token }
  await expect(manager.ensure()).resolves.toEqual(endpoint)
  expect(deps.probe).toHaveBeenCalledWith(endpoint, 2000)
  expect(manager.ownedDesktopProjects?.()).toBeUndefined()
  // Remembered: nothing is read or probed again without a refresh.
  await expect(manager.ensure()).resolves.toEqual(endpoint)
  expect(deps.probe).toHaveBeenCalledTimes(1)
  await manager.stopOwned()
  expect(deps.spawn).not.toHaveBeenCalled()
})

test('replaces a server.json that nobody answers for', async () => {
  const { world, deps, manager } = fakeWorld(info(4000))
  // A dead server and a wrong token look the same: the probe fails.
  world.alive.clear()
  const endpoint = await manager.ensure()
  expect(endpoint).toEqual(endpointOf(world.spawned[0]!.process))
  expect(deps.probe).toHaveBeenCalledTimes(1)
})

test('reads server.json again on refresh after a foreign server was replaced', async () => {
  const { world, deps, manager } = fakeWorld(info(4000, 'first'))
  await manager.ensure()
  world.published = info(4001, 'second')
  world.alive = new Set([world.published.token])
  await expect(manager.ensure()).resolves.toMatchObject({ token: token('first') })
  const refreshed = manager.ensure({ refresh: true })
  // A caller that arrives during the check must not get the address being checked.
  const concurrent = manager.ensure()
  await expect(refreshed).resolves.toMatchObject({ token: token('second') })
  await expect(concurrent).resolves.toMatchObject({ token: token('second') })
  expect(deps.spawn).not.toHaveBeenCalled()
})

test('shares one start between concurrent callers', async () => {
  const { deps, manager } = fakeWorld()
  const [first, second] = await Promise.all([manager.ensure(), manager.ensure({ refresh: true })])
  expect(first).toEqual(second)
  expect(deps.spawn).toHaveBeenCalledTimes(1)
})

test('keeps the address of its own running server, even on refresh', async () => {
  const { deps, manager } = fakeWorld()
  const endpoint = await manager.ensure()
  await expect(manager.ensure({ refresh: true })).resolves.toEqual(endpoint)
  expect(deps.spawn).toHaveBeenCalledTimes(1)
  expect(deps.readInfo).toHaveBeenCalledTimes(1)
})

test('starts a new server after its own one exited', async () => {
  const { world, deps, manager } = fakeWorld()
  const first = await manager.ensure()
  world.spawned[0]!.exit()
  await world.spawned[0]!.process.exited
  const second = await manager.ensure()
  expect(second).not.toEqual(first)
  expect(second).toEqual(endpointOf(world.spawned[1]!.process))
  expect(deps.spawn).toHaveBeenCalledTimes(2)
})

test('stops its own server once, including one that is still starting', async () => {
  const { world, deps, manager } = fakeWorld()
  const real = deps.spawn.getMockImplementation()!
  const started = Promise.withResolvers<void>()
  deps.spawn.mockImplementationOnce(async () => {
    await started.promise
    return real()
  })
  const starting = manager.ensure()
  // A turn of the event loop, not a delay: the start is under way.
  await new Promise((done) => setImmediate(done))
  expect(deps.spawn).toHaveBeenCalledTimes(1)
  const stopping = Promise.all([manager.stopOwned(), manager.stopOwned()])
  started.resolve()
  await Promise.all([starting, stopping])
  expect(world.spawned[0]!.process.stop).toHaveBeenCalledTimes(1)
  await manager.stopOwned()
})

test('reports a failed start and tries again on the next call', async () => {
  const { deps, manager } = fakeWorld()
  deps.spawn.mockRejectedValueOnce(new Error('no node'))
  await expect(manager.ensure()).rejects.toThrow('no node')
  await expect(manager.ensure()).resolves.toMatchObject({ token: token('owned-5000') })
  // Nothing to wait for or to stop after a failure.
  const failing = fakeWorld()
  failing.deps.spawn.mockRejectedValueOnce(new Error('no node'))
  await expect(failing.manager.ensure()).rejects.toThrow('no node')
  await expect(failing.manager.stopOwned()).resolves.toBeUndefined()
})

// Behaves like Electron: quit() is ignored until will-quit has been handled, which includes
// the microtasks queued by its listeners.
function fakeApp() {
  let listener: ((event: { preventDefault(): void }) => void) | undefined
  let handling = false
  const app = {
    exited: false,
    on(_name: string, next: typeof listener) {
      listener = next
    },
    quit() {
      if (handling || app.exited) return
      handling = true
      let prevented = false
      listener?.({
        preventDefault: () => {
          prevented = true
        },
      })
      setImmediate(() => {
        handling = false
        app.exited = !prevented
      })
    },
  }
  return app
}

test.each([
  ['there is nothing to wait for', () => Promise.resolve()],
  ['shutting down fails', () => Promise.reject(new Error('stuck'))],
])('quits although %s', async (_case, shutDown) => {
  const app = fakeApp()
  holdQuit(app as unknown as App, shutDown)
  app.quit()
  await expect.poll(() => app.exited).toBe(true)
})

test('holds quitting until shutting down is done, which happens once', async () => {
  const app = fakeApp()
  const { promise, resolve } = Promise.withResolvers<void>()
  const shutDown = vi.fn(() => promise)
  holdQuit(app as unknown as App, shutDown)
  app.quit()
  await new Promise((done) => setImmediate(done))
  app.quit()
  await new Promise((done) => setImmediate(done))
  expect(app.exited).toBe(false)
  resolve()
  await expect.poll(() => app.exited).toBe(true)
  expect(shutDown).toHaveBeenCalledTimes(1)
})

test('does not hold quitting before there is anything to shut down', async () => {
  const app = fakeApp()
  holdQuit(app as unknown as App, () => undefined)
  app.quit()
  await expect.poll(() => app.exited).toBe(true)
})

test('reads server.json, treating a missing or broken file as no server', async () => {
  const home = await temporaryDir()
  await expect(readServerInfo(home)).resolves.toBeNull()
  await writeFile(join(home, SERVER_INFO_FILE), '{')
  await expect(readServerInfo(home)).resolves.toBeNull()
  await writeFile(join(home, SERVER_INFO_FILE), JSON.stringify(info(4000)))
  await expect(readServerInfo(home)).resolves.toEqual(info(4000))
})

test('finds a real server through server.json and rejects a wrong token', async () => {
  const home = await temporaryDir()
  // A home that is already prepared: the start must not run the Windows tools here.
  await writeFile(join(home, HOME_MARKER_FILE), '')
  const server = await startServer({ home, version: '0.0.0' })
  try {
    const probe = createProbe('0.0.0')
    const spawn = vi.fn(async () => fakeProcess(5000).process)
    const manager = createServerManager({ home, spawn, probe, readInfo: readServerInfo })
    await expect(manager.ensure()).resolves.toEqual({ wsUrl: server.wsUrl, token: server.token })
    expect(spawn).not.toHaveBeenCalled()
    await expect(probe({ wsUrl: server.wsUrl, token: token('wrong') }, 2000)).resolves.toBe(false)
    await manager.stopOwned()
    // Still running: it was not started by this manager.
    await expect(probe({ wsUrl: server.wsUrl, token: server.token }, 2000)).resolves.toBe(true)
  } finally {
    await server.close()
  }
  await expect(
    createProbe('0.0.0')({ wsUrl: server.wsUrl, token: server.token }, 2000),
  ).resolves.toBe(false)
})

test('gives up on a server that never answers', async () => {
  let closed = false
  class SilentSocket {
    close() {
      closed = true
    }
  }
  vi.useFakeTimers()
  try {
    const probe = createProbe('0.0.0', SilentSocket as unknown as typeof WebSocket)
    const result = probe({ wsUrl: 'ws://127.0.0.1:1/ws', token: token('silent') }, 2000)
    await vi.advanceTimersByTimeAsync(2000)
    await expect(result).resolves.toBe(false)
    expect(closed).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

// A server.json can be written by anything that runs as the user. Its address must not make
// the app send the token to another machine, or hand such an address to the interface.
const foreignAddresses = [
  'ws://evil.example:4000/ws',
  'ws://user@127.0.0.1:4000/ws',
  'ws://user:secret@127.0.0.1:4000/ws',
  'ws://127.0.0.1:4000/other',
  'ws://127.0.0.1:4000/ws/',
  'ws://127.0.0.1:4000/WS',
  'wss://127.0.0.1:4000/ws',
  'ws://127.0.0.1:4000/ws#x',
  'ws://127.0.0.1:4000/ws#',
  'ws://127.0.0.1.evil.example:4000/ws',
  'ws://0.0.0.0:4000/ws',
  'not an address',
]

test.each(foreignAddresses)('does not read %s from server.json', async (wsUrl) => {
  const home = await temporaryDir()
  await writeFile(join(home, SERVER_INFO_FILE), JSON.stringify({ ...info(4000), wsUrl }))
  await expect(readServerInfo(home)).resolves.toBeNull()
})

test.each(foreignAddresses)('starts its own server instead of probing %s', async (wsUrl) => {
  const { world, deps, manager } = fakeWorld({ ...info(4000), wsUrl })
  world.alive.add(world.published!.token)
  const endpoint = await manager.ensure()
  expect(deps.probe).not.toHaveBeenCalled()
  expect(endpoint).toEqual(endpointOf(world.spawned[0]!.process))
})

test.each(foreignAddresses)('does not open a socket to %s', async (wsUrl) => {
  const sockets = vi.fn()
  class RecordingSocket {
    constructor(url: string) {
      sockets(url)
    }
    close() {}
  }
  const probe = createProbe('0.0.0', RecordingSocket as unknown as typeof WebSocket)
  await expect(probe({ wsUrl, token: token('any') }, 2000)).resolves.toBe(false)
  expect(sockets).not.toHaveBeenCalled()
})

test.each(['ws://127.0.0.1:4000/ws', 'ws://localhost:4000/ws', 'ws://[::1]:4000/ws'])(
  'still probes the loopback address %s',
  async (wsUrl) => {
    const published = { ...info(4000), wsUrl }
    const { world, deps, manager } = fakeWorld(published)
    world.alive.add(published.token)
    await expect(manager.ensure()).resolves.toEqual({ wsUrl, token: published.token })
    expect(deps.probe).toHaveBeenCalledTimes(1)
    expect(deps.spawn).not.toHaveBeenCalled()
  },
)

const turn = () => new Promise((done) => setImmediate(done))

test('stops its own server once, however many times it is asked', async () => {
  const { world, manager } = fakeWorld()
  await manager.ensure()
  const { stop } = world.spawned[0]!.process
  const stopped = Promise.withResolvers<void>()
  vi.mocked(stop).mockImplementation(() => stopped.promise)
  const stopping = [manager.stopOwned(), manager.stopOwned()]
  await turn()
  stopped.resolve()
  await Promise.all(stopping)
  await manager.stopOwned()
  expect(stop).toHaveBeenCalledTimes(1)
})

test('refuses to hand out a server that is being stopped, and to start another', async () => {
  const { world, deps, manager } = fakeWorld()
  await manager.ensure()
  const stopped = Promise.withResolvers<void>()
  vi.mocked(world.spawned[0]!.process.stop).mockImplementation(() => stopped.promise)
  const stopping = manager.stopOwned()
  await expect(manager.ensure()).rejects.toThrow('Server manager is stopping')
  await expect(manager.ensure({ refresh: true })).rejects.toThrow('Server manager is stopping')
  // The process is gone, but the app is still on its way out: nothing may replace it.
  world.spawned[0]!.exit()
  stopped.resolve()
  await stopping
  await expect(manager.ensure()).rejects.toThrow('Server manager is stopping')
  expect(deps.spawn).toHaveBeenCalledTimes(1)
})

test('does not probe a published server when asked to stop while reading its file', async () => {
  const published = info(4000)
  const { world, deps, manager } = fakeWorld(published)
  // The server is dead, so a probe would only run into its timeout.
  const read = Promise.withResolvers<ServerInfo | null>()
  deps.readInfo.mockImplementationOnce(() => read.promise)
  const ensuring = manager.ensure()
  const refused = expect(ensuring).rejects.toThrow('Server manager is stopping')
  await turn()
  expect(deps.readInfo).toHaveBeenCalledTimes(1)
  const stopping = manager.stopOwned()
  read.resolve(world.published!)
  await stopping
  await refused
  expect(deps.probe).not.toHaveBeenCalled()
  expect(deps.spawn).not.toHaveBeenCalled()
})

test('does not start a server when asked to stop while looking for one', async () => {
  const published = info(4000)
  const { deps, manager } = fakeWorld(published)
  const answer = Promise.withResolvers<boolean>()
  deps.probe.mockImplementationOnce(() => answer.promise)
  const ensuring = manager.ensure()
  const refused = expect(ensuring).rejects.toThrow('Server manager is stopping')
  await turn()
  expect(deps.probe).toHaveBeenCalledTimes(1)
  const stopping = manager.stopOwned()
  // Nobody answers for the file, which would make the manager start a server of its own.
  answer.resolve(false)
  await stopping
  await refused
  expect(deps.spawn).not.toHaveBeenCalled()
})

test('returns a private project authority only while its actual owned process is active', async () => {
  const { deps, manager } = fakeWorld()
  const make = deps.spawn.getMockImplementation()!
  const authority = {
    ready: () => true,
    acquireNativeFolder: vi.fn(async () => undefined),
    close: vi.fn(),
  }
  deps.spawn.mockImplementationOnce(async () => ({ ...(await make()), desktopProjects: authority }))
  expect(manager.ownedDesktopProjects?.()).toBeUndefined()
  await manager.ensure()
  expect(manager.ownedDesktopProjects?.()).toBe(authority)
  await manager.stopOwned()
  expect(manager.ownedDesktopProjects?.()).toBeUndefined()
})
