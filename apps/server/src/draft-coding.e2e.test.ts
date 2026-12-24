import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PROTOCOL_VERSION,
  DRAFT_CODING_PROVIDER_ID,
  addProject,
  advanceDraftCoding,
  cancelDraftCoding,
  getDraftCodingAvailability,
  getDraftCodingStatus,
  getDraftCodingUsageSupport,
  projectsTopic,
  renameProject,
  startDraftCoding,
  type Project,
} from '@braskit/contracts'
import { createRpcClient, type RpcClient } from '@braskit/rpc'
import { afterEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import type { DraftCodingProvider, DraftCodingReadTicket } from './agents/draft-coding-provider.ts'
import { startServer, type RunningServer } from './server.ts'
import { preparedHome } from './test-home.ts'

const clients: RpcClient[] = []
const sockets: WebSocket[] = []
const roots: string[] = []
const servers: RunningServer[] = []
const timers = {
  setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
}
async function start(provider?: DraftCodingProvider) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'braskit-draft-coding-')))
  roots.push(root)
  const home = await preparedHome(root)
  const folder = join(root, 'workspace')
  await mkdir(folder)
  const server = await startServer({
    home,
    version: 'test',
    ...(provider && { draftCodingProvider: provider }),
  })
  servers.push(server)
  return { root, home, folder, server }
}
async function connect(server: RunningServer) {
  const socket = new WebSocket(server.wsUrl)
  sockets.push(socket)
  await once(socket, 'open')
  const welcome = once(socket, 'message')
  socket.send(
    JSON.stringify({
      type: 'hello',
      protocol: PROTOCOL_VERSION,
      token: server.token,
      client: { name: 'test', version: '0' },
    }),
  )
  expect(JSON.parse(String((await welcome)[0]))).toMatchObject({ type: 'welcome' })
  const client = createRpcClient({ timers })
  clients.push(client)
  socket.on('message', (data) => client.receive(data.toString()))
  socket.on('close', () => client.detach())
  client.attach({ send: (text) => socket.send(text) })
  return { client, socket }
}
afterEach(async () => {
  for (const client of clients.splice(0)) client.dispose()
  for (const socket of sockets.splice(0)) socket.terminate()
  for (const server of servers.splice(0)) await server.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function registered(client: RpcClient, path: string) {
  const rows = new Map<string, Project>()
  const drop = client.subscribe(
    projectsTopic,
    {},
    {
      snapshot({ items }) {
        for (const row of items) rows.set(row.id, row)
      },
      delta({ upsert, remove }) {
        for (const item of upsert) rows.set(item.id, item)
        for (const id of remove) rows.delete(id)
      },
    },
  )
  try {
    const { projectId } = await client.call(addProject, {
      commandId: randomUUID(),
      input: { path },
    })
    await vi.waitFor(() => expect(rows.get(projectId)?.inspection.status).toBe('ok'))
    return projectId
  } finally {
    drop()
  }
}

test('default local server reports separate coding unavailable', { timeout: 30_000 }, async () => {
  const { server } = await start()
  const { client } = await connect(server)
  expect(await client.call(getDraftCodingAvailability, {})).toEqual({ configured: false })
  expect(await client.call(getDraftCodingUsageSupport, {})).toEqual({ supported: true })
  await expect(
    client.call(startDraftCoding, {
      projectId: randomUUID(),
      runId: randomUUID(),
      sequence: 1,
      acknowledged: true,
      instruction: 'synthetic task',
      approvedText: 'synthetic fragment',
    }),
  ).rejects.toMatchObject({ code: 'rejected' })
})

test(
  'real loopback scope, project mutation, disconnect, and ephemeral coding input',
  { timeout: 30_000 },
  async () => {
    const instruction = 'SYNTHETIC_ONLY_INSTRUCTION_d3f7'
    const approvedText = 'SYNTHETIC_ONLY_SELECTION_ac21'
    const newText = 'SYNTHETIC_ONLY_PROPOSAL_e876'
    const ticket: DraftCodingReadTicket = Object.freeze({ kind: 'draft-coding-read-ticket' })
    const readUsage = { kind: 'reported', inputTokens: 11, outputTokens: 2 } as const
    const proposalUsage = { kind: 'reported', inputTokens: 19, outputTokens: 4 } as const
    const begin = vi.fn(async () => ({ ticket, usage: readUsage }))
    const propose = vi.fn(async () => ({
      proposal: { oldText: approvedText, newText },
      usage: proposalUsage,
    }))
    const discard = vi.fn()
    const { server, folder, home } = await start({
      id: DRAFT_CODING_PROVIDER_ID,
      begin,
      propose,
      discard,
    })
    const first = await connect(server),
      second = await connect(server)
    expect(await first.client.call(getDraftCodingAvailability, {})).toEqual({ configured: true })
    expect(await first.client.call(getDraftCodingUsageSupport, {})).toEqual({ supported: true })
    expect(begin).not.toHaveBeenCalled()
    expect(propose).not.toHaveBeenCalled()
    const projectId = await registered(first.client, folder)
    const otherFolder = join(folder, 'second')
    await mkdir(otherFolder)
    const otherProject = await registered(first.client, otherFolder)
    const snapshot = (client: RpcClient, id = projectId) =>
      client.call(getDraftCodingStatus, { projectId: id })
    expect(await snapshot(first.client)).toEqual({ kind: 'none' })
    const runId = randomUUID()
    const input = {
      projectId,
      runId,
      sequence: 1,
      acknowledged: true as const,
      instruction,
      approvedText,
    }
    expect(await first.client.call(startDraftCoding, input)).toEqual({
      kind: 'read_requested',
      runId,
    })
    expect(await snapshot(first.client)).toEqual({ kind: 'active', phase: 'awaiting' })
    expect(await snapshot(first.client, otherProject)).toEqual({ kind: 'none' })
    expect(await snapshot(second.client)).toEqual({ kind: 'none' })
    expect(begin).toHaveBeenCalledTimes(1)
    expect(propose).not.toHaveBeenCalled()
    expect(await second.client.call(cancelDraftCoding, { runId })).toEqual({ cancelled: false })
    await expect(second.client.call(advanceDraftCoding, { runId })).rejects.toMatchObject({
      code: 'rejected',
    })
    await first.client.call(renameProject, {
      commandId: randomUUID(),
      input: { projectId, name: 'Renamed synthetic' },
    })
    await expect(first.client.call(advanceDraftCoding, { runId })).rejects.toMatchObject({
      code: 'rejected',
    })
    expect(propose).not.toHaveBeenCalled()
    expect(await snapshot(first.client)).toEqual({ kind: 'none' })
    const completeId = randomUUID()
    expect(
      await first.client.call(startDraftCoding, {
        ...input,
        runId: completeId,
        sequence: 2,
        reportUsage: true,
      }),
    ).toEqual({ kind: 'read_requested', runId: completeId, usage: readUsage })
    expect(await first.client.call(advanceDraftCoding, { runId: completeId })).toEqual({
      kind: 'proposal',
      runId: completeId,
      oldText: approvedText,
      newText,
      usage: proposalUsage,
    })
    expect(propose).toHaveBeenCalledTimes(1)
    expect(await snapshot(first.client)).toEqual({ kind: 'none' })
    const cancelledId = randomUUID()
    await first.client.call(startDraftCoding, { ...input, runId: cancelledId, sequence: 3 })
    expect(await first.client.call(cancelDraftCoding, { runId: cancelledId })).toEqual({
      cancelled: true,
    })
    await expect(
      first.client.call(advanceDraftCoding, { runId: cancelledId }),
    ).rejects.toMatchObject({ code: 'rejected' })
    expect(propose).toHaveBeenCalledTimes(1)
    expect(await snapshot(first.client)).toEqual({ kind: 'none' })
    const obsoleteId = randomUUID()
    await first.client.call(startDraftCoding, { ...input, runId: obsoleteId, sequence: 4 })
    const closed = once(first.socket, 'close')
    first.socket.send(Buffer.from('binary frame'))
    await closed
    await vi.waitFor(() => expect(discard).toHaveBeenCalledTimes(4))
    await expect(
      second.client.call(advanceDraftCoding, { runId: obsoleteId }),
    ).rejects.toMatchObject({ code: 'rejected' })
    expect(propose).toHaveBeenCalledTimes(1)
    expect(await snapshot(second.client)).toEqual({ kind: 'none' })
    await server.close()
    const db = await readFile(join(home, 'state.sqlite'))
    for (const marker of [instruction, approvedText, newText])
      expect(db.includes(Buffer.from(marker))).toBe(false)
  },
)
