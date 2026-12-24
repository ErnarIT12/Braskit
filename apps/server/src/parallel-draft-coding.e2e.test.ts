import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DRAFT_CODING_PROVIDER_ID,
  PROTOCOL_VERSION,
  addProject,
  advanceParallelDraftCoding,
  cancelParallelDraftCoding,
  getParallelDraftCodingAvailability,
  getCodingProjectOverview,
  getParallelDraftCodingStatus,
  projectsTopic,
  startDraftCoding,
  startParallelDraftCoding,
  type Project,
} from '@braskit/contracts'
import { createRpcClient, type RpcClient } from '@braskit/rpc'
import { expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import type {
  DraftCodingProvider,
  DraftCodingReadTicket,
  DraftCodingBeginResult,
} from './agents/draft-coding-provider.ts'
import { startServer, type RunningServer } from './server.ts'
import { preparedHome } from './test-home.ts'

const timers = {
  setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
}
async function connect(server: RunningServer) {
  const socket = new WebSocket(server.wsUrl)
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
  socket.on('message', (data) => client.receive(data.toString()))
  socket.on('close', () => client.detach())
  client.attach({ send: (text) => socket.send(text) })
  return { client, socket }
}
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
const usage = { kind: 'reported', inputTokens: 11, outputTokens: 2 } as const
function lane(replacement: string) {
  const pending = Promise.withResolvers<DraftCodingBeginResult>()
  const ticket: DraftCodingReadTicket = Object.freeze({ kind: 'draft-coding-read-ticket' })
  let busy = false
  const begin = vi.fn(async () => {
    busy = true
    try {
      return await pending.promise
    } finally {
      busy = false
    }
  })
  const propose = vi.fn(async () => ({
    proposal: { oldText: 'SYNTHETIC_PAIR_SELECTED', newText: replacement },
    usage,
  }))
  const discard = vi.fn()
  const provider: DraftCodingProvider = {
    id: DRAFT_CODING_PROVIDER_ID,
    transportAvailable: () => !busy,
    begin,
    propose,
    discard,
  }
  return {
    provider,
    begin,
    propose,
    discard,
    ticket,
    release: () => pending.resolve({ ticket, usage }),
  }
}

test(
  'actual loopback pair is isolated by owner and project, sibling can complete while cancelled raw request drains',
  { timeout: 30_000 },
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'braskit-parallel-coding-')))
    const home = await preparedHome(root)
    const firstFolder = join(root, 'alpha'),
      secondFolder = join(root, 'beta')
    await mkdir(firstFolder)
    await mkdir(secondFolder)
    const a = lane('SYNTHETIC_PAIR_A'),
      b = lane('SYNTHETIC_PAIR_B'),
      solo = lane('solo')
    let server: RunningServer | undefined
    let first: Awaited<ReturnType<typeof connect>> | undefined
    let second: Awaited<ReturnType<typeof connect>> | undefined
    try {
      server = await startServer({
        home,
        version: 'test',
        draftCodingProvider: solo.provider,
        parallelDraftCodingProviders: [a.provider, b.provider],
      })
      first = await connect(server)
      second = await connect(server)
      const client = first.client,
        foreign = second.client
      const projectId = await registered(client, firstFolder)
      const other = await registered(client, secondFolder)
      expect(await client.call(getParallelDraftCodingAvailability, {})).toEqual({
        configured: true,
      })
      const groupId = randomUUID()
      const input = {
        projectId,
        groupId,
        sequence: 1,
        approvedText: 'SYNTHETIC_PAIR_SELECTED',
        tasks: [
          { instruction: 'SYNTHETIC_PAIR_TASK_A', acknowledged: true as const },
          { instruction: 'SYNTHETIC_PAIR_TASK_B', acknowledged: true as const },
        ] as [
          { instruction: string; acknowledged: true },
          { instruction: string; acknowledged: true },
        ],
      }
      const pending = client.call(startParallelDraftCoding, input)
      await vi.waitFor(() => {
        expect(a.begin).toHaveBeenCalledOnce()
        expect(b.begin).toHaveBeenCalledOnce()
      })
      expect(await client.call(getParallelDraftCodingStatus, { projectId })).toEqual({
        kind: 'active',
        workers: ['begin', 'begin'],
      })
      expect(await foreign.call(getParallelDraftCodingStatus, { projectId })).toEqual({
        kind: 'none',
      })
      expect(await client.call(getParallelDraftCodingStatus, { projectId: other })).toEqual({
        kind: 'none',
      })
      const missing = randomUUID()
      expect(
        await client.call(getCodingProjectOverview, { projectIds: [other, projectId, missing] }),
      ).toEqual({
        rows: [
          {
            projectId: other,
            kind: 'reported',
            single: { kind: 'none' },
            parallel: { kind: 'none' },
          },
          {
            projectId,
            kind: 'reported',
            single: { kind: 'none' },
            parallel: { kind: 'active', workers: ['begin', 'begin'] },
          },
          { projectId: missing, kind: 'unavailable' },
        ],
      })
      expect(
        await foreign.call(getCodingProjectOverview, { projectIds: [projectId, other] }),
      ).toEqual({
        rows: [
          { projectId, kind: 'reported', single: { kind: 'none' }, parallel: { kind: 'none' } },
          {
            projectId: other,
            kind: 'reported',
            single: { kind: 'none' },
            parallel: { kind: 'none' },
          },
        ],
      })
      expect(a.begin).toHaveBeenCalledOnce()
      expect(b.begin).toHaveBeenCalledOnce()
      expect(solo.begin).not.toHaveBeenCalled()
      expect(a.propose).not.toHaveBeenCalled()
      expect(b.propose).not.toHaveBeenCalled()
      expect(await foreign.call(cancelParallelDraftCoding, { groupId, slot: 'all' })).toEqual({
        cancelled: false,
      })
      expect(await client.call(cancelParallelDraftCoding, { groupId, slot: 'a' })).toEqual({
        cancelled: true,
      })
      expect(await client.call(getParallelDraftCodingStatus, { projectId })).toEqual({
        kind: 'active',
        workers: ['draining', 'begin'],
      })
      b.release()
      expect(await pending).toEqual({
        groupId,
        workers: [{ kind: 'unavailable' }, { kind: 'read_requested', usage }],
      })
      await expect(
        foreign.call(advanceParallelDraftCoding, { groupId, slot: 'b' }),
      ).rejects.toMatchObject({ code: 'rejected' })
      expect(await client.call(advanceParallelDraftCoding, { groupId, slot: 'b' })).toEqual({
        groupId,
        slot: 'b',
        oldText: 'SYNTHETIC_PAIR_SELECTED',
        newText: 'SYNTHETIC_PAIR_B',
        usage,
      })
      await expect(
        client.call(startDraftCoding, {
          projectId,
          runId: randomUUID(),
          sequence: 1,
          acknowledged: true,
          instruction: 'solo',
          approvedText: 'selected',
        }),
      ).rejects.toMatchObject({ code: 'rejected' })
      expect(solo.begin).not.toHaveBeenCalled()
      expect(a.propose).not.toHaveBeenCalled()
      expect(b.propose).toHaveBeenCalledOnce()
      a.release()
      await vi.waitFor(() => expect(a.discard).toHaveBeenCalledExactlyOnceWith(a.ticket))
      expect(await client.call(getParallelDraftCodingStatus, { projectId })).toEqual({
        kind: 'none',
      })
      await server.close()
      const db = await readFile(join(home, 'state.sqlite'))
      for (const marker of [
        'SYNTHETIC_PAIR_SELECTED',
        'SYNTHETIC_PAIR_TASK_A',
        'SYNTHETIC_PAIR_TASK_B',
        'SYNTHETIC_PAIR_A',
        'SYNTHETIC_PAIR_B',
      ])
        expect(db.includes(Buffer.from(marker))).toBe(false)
    } finally {
      for (const link of [first, second]) {
        link?.client.dispose()
        link?.socket.terminate()
      }
      a.release()
      b.release()
      await server?.close()
      await rm(root, { recursive: true, force: true })
    }
  },
)
