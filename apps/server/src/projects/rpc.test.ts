import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ALL_SCOPES,
  addProject,
  projectsTopic,
  refreshProject,
  removeProject,
  renameProject,
  type Project,
} from '@braskit/contracts'
import { createEventCore, createMemoryStorage, projectsModule } from '@braskit/core'
import { createRpcClient, createRpcServer } from '@braskit/rpc'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { resolveProjectPath, type ResolvedProjectPath } from './paths.ts'
import { projectMethods, projectTopics } from './rpc.ts'

// The real resolver, wrapped so that a test can see and delay the visits to the disk.
vi.mock('./paths.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./paths.ts')>()
  return { ...actual, resolveProjectPath: vi.fn(actual.resolveProjectPath) }
})

let root: string
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'braskit-')))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})
async function folder() {
  const path = join(root, randomUUID())
  await mkdir(path)
  return path
}

// A client and a server joined in memory, over the real core and an in-memory storage.
function connect() {
  const storage = createMemoryStorage()
  const core = createEventCore({
    storage,
    modules: [projectsModule],
    clock: { now: () => 0 },
    newId: randomUUID,
  })
  const server = createRpcServer({
    methods: projectMethods(core),
    topics: projectTopics(storage),
    position: () => core.position(),
  })
  core.onCommit((batch) => server.publish(batch))
  const client = createRpcClient({
    timers: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    },
  })
  let deliver: (text: string) => void = () => {}
  server.connect(
    {
      send: (text) => client.receive(text),
      close: () => {},
      onMessage: (listener) => (deliver = listener),
      onClose: () => {},
    },
    { id: 'session-1', scopes: ALL_SCOPES },
  )
  client.attach({ send: (text) => deliver(text) })
  const add = (path: string, options: { commandId?: string; name?: string } = {}) =>
    client.call(addProject, {
      commandId: options.commandId ?? randomUUID(),
      input: { path, ...(options.name !== undefined && { name: options.name }) },
    })
  const projects = () => storage.list('projects') as Project[]
  return { storage, core, client, add, projects }
}
let app: ReturnType<typeof connect>
beforeEach(() => {
  app = connect()
  vi.mocked(resolveProjectPath).mockClear()
})
afterEach(() => app.client.dispose())

const rejected = (reason: string) => ({ code: 'rejected', data: { reason } })

test('adds the resolved folder and acknowledges with its id', async () => {
  const path = await folder()
  const ack = await app.add(path + '/')
  expect(ack).toEqual({ position: 2, projectId: expect.any(String) })
  expect(app.projects()).toMatchObject([
    { id: ack.projectId, path, name: path.slice(root.length + 1) },
  ])
})

test('prefers the name given by the client', async () => {
  await app.add(await folder(), { name: 'Chosen name' })
  expect(app.projects()).toMatchObject([{ name: 'Chosen name' }])
})

test('acts for the session that sent the command', async () => {
  const execute = vi.spyOn(app.core, 'execute')
  const { projectId } = await app.add(await folder())
  await app.client.call(removeProject, { commandId: randomUUID(), input: { projectId } })
  expect(execute.mock.calls.map(([command]) => command.actor)).toEqual([
    { kind: 'user', id: 'session-1' },
    { kind: 'user', id: 'session-1' },
  ])
})

test('rejects a folder that cannot be added with the reason', async () => {
  await expect(app.add('relative')).rejects.toMatchObject(rejected('not_absolute'))
  await expect(app.add(join(root, 'absent'))).rejects.toMatchObject(rejected('not_found'))
  expect(app.projects()).toEqual([])
})

test('rejects a folder that was already added', async () => {
  const path = await folder()
  await app.add(path)
  await expect(app.add(path)).rejects.toMatchObject(rejected('project_path_exists'))
})

test('repeats an accepted command without visiting the disk', async () => {
  const path = await folder()
  const commandId = randomUUID()
  const first = await app.add(path, { commandId })
  await rm(path, { recursive: true })
  expect(await app.add(path, { commandId })).toEqual(first)
  expect(resolveProjectPath).toHaveBeenCalledTimes(1)
  expect(app.projects()).toHaveLength(1)
})

test('repeats a rejection of the core without visiting the disk', async () => {
  const path = await folder()
  await app.add(path)
  const commandId = randomUUID()
  await expect(app.add(path, { commandId })).rejects.toMatchObject(rejected('project_path_exists'))
  await rm(path, { recursive: true })
  await expect(app.add(path, { commandId })).rejects.toMatchObject(rejected('project_path_exists'))
  expect(resolveProjectPath).toHaveBeenCalledTimes(2)
})

// A client resends after a reconnect while the first attempt may still be reading the disk.
test('answers a slow attempt with the outcome of a faster one', async () => {
  const path = await folder()
  const commandId = randomUUID()
  const slow = Promise.withResolvers<ResolvedProjectPath>()
  vi.mocked(resolveProjectPath).mockImplementationOnce(() => slow.promise)
  const first = app.add(path, { commandId })
  const second = await app.add(path, { commandId })
  slow.resolve({ ok: false, code: 'not_found', message: 'Folder not found' })
  expect(await first).toEqual(second)
})

test('refuses a command id that belongs to another command', async () => {
  const commandId = randomUUID()
  const { projectId } = await app.add(await folder(), { commandId })
  await expect(
    app.client.call(removeProject, { commandId, input: { projectId } }),
  ).rejects.toMatchObject(rejected('duplicate_command_id'))
})

test('renames, refreshes and removes a project', async () => {
  const { projectId } = await app.add(await folder())
  const command = <I>(input: I) => ({ commandId: randomUUID(), input })
  expect(await app.client.call(renameProject, command({ projectId, name: 'New' }))).toEqual({
    position: 3,
  })
  expect(app.projects()).toMatchObject([{ name: 'New' }])
  expect(await app.client.call(refreshProject, command({ projectId }))).toEqual({ position: 4 })
  expect(await app.client.call(removeProject, command({ projectId }))).toEqual({ position: 5 })
  expect(app.projects()).toEqual([])
})

test.each([
  ['rename', renameProject],
  ['refresh', refreshProject],
  ['remove', removeProject],
])('rejects %s of an unknown project', async (_, method) => {
  const params = { commandId: randomUUID(), input: { projectId: randomUUID(), name: 'x' } }
  await expect(app.client.call(method, params)).rejects.toMatchObject(rejected('project_not_found'))
})

test('serves the projects as a collection', async () => {
  const { projectId } = await app.add(await folder())
  const snapshot = await new Promise((resolve) =>
    app.client.subscribe(
      projectsTopic,
      {},
      {
        snapshot: resolve,
        delta: () => {},
      },
    ),
  )
  expect(snapshot).toMatchObject({ items: [{ id: projectId }] })
})
