import {
  DRAFT_CODING_PROVIDER_ID,
  PROJECTS_COLLECTION,
  Project,
  type Timers,
} from '@braskit/contracts'
import type { RpcConnectionLifetime } from '@braskit/rpc'
import { expect, test, vi } from 'vitest'
import type { DraftCodingProvider, DraftCodingReadTicket } from './draft-coding-provider.ts'
import {
  createDraftCodingRuns,
  DRAFT_CODING_CONFIRM_MS,
  DRAFT_CODING_STAGE_MS,
} from './draft-coding-runs.ts'

const projectId = '00000000-0000-4000-8000-000000000001'
const otherProject = '00000000-0000-4000-8000-000000000002'
const runId = '00000000-0000-4000-8000-000000000003'
const secondId = '00000000-0000-4000-8000-000000000004'
const time = '2026-01-01T00:00:00.000Z'
const ticket: DraftCodingReadTicket = Object.freeze({ kind: 'draft-coding-read-ticket' })

function owner() {
  let alive = true
  const listeners = new Set<() => void>()
  const connection: RpcConnectionLifetime = {
    isOpen: () => alive,
    onClose(listener) {
      if (!alive) {
        listener()
        return () => {}
      }
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  return {
    connection,
    close() {
      alive = false
      const snapshot = Array.from(listeners)
      for (const listener of snapshot) listener()
      listeners.clear()
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((ok, no) => {
    resolve = ok
    reject = no
  })
  return { promise, resolve, reject }
}
function fixture(provider?: DraftCodingProvider) {
  let now = 100
  let committed = true
  const rows = new Map<string, Project>(
    [projectId, otherProject].map((id) => [
      id,
      Project.parse({
        id,
        name: 'Synthetic',
        path: '/synthetic',
        pathKey: '/synthetic',
        addedAt: time,
        updatedAt: time,
        inspection: { status: 'ok', isGitRepo: false, inspectedAt: time },
      }),
    ]),
  )
  const handles = new Map<object, { at: number; callback: () => void }>()
  const timers: Timers = {
    setTimeout(callback, ms) {
      const handle = {}
      handles.set(handle, { at: now + ms, callback })
      return handle
    },
    clearTimeout(handle) {
      handles.delete(handle as object)
    },
  }
  const begin = vi.fn(async () => ticket)
  const propose = vi.fn(async () => ({ oldText: 'old', newText: 'new' }))
  const discard = vi.fn()
  const adapter: DraftCodingProvider = { id: DRAFT_CODING_PROVIDER_ID, begin, propose, discard }
  const storage = {
    get: vi.fn((collection: string, id: string) =>
      collection === PROJECTS_COLLECTION ? (rows.get(id) ?? null) : null,
    ),
  }
  const runs = createDraftCodingRuns({
    provider: provider ?? adapter,
    storage,
    clock: { now: () => now },
    timers,
    isCommitted: () => committed,
  })
  const link = owner()
  return {
    runs,
    begin,
    propose,
    discard,
    storage,
    rows,
    link,
    handles,
    now: (value: number) => {
      now = value
    },
    commit: (value: boolean) => {
      committed = value
    },
    advanceTime(ms: number) {
      now += ms
      for (const [key, task] of Array.from(handles)) {
        if (task.at > now) continue
        handles.delete(key)
        task.callback()
      }
    },
  }
}
const input = {
  projectId,
  runId,
  sequence: 1,
  acknowledged: true as const,
  instruction: 'Replace this',
  approvedText: 'old',
}
const rejected = { code: 'rejected' }

test('explicit start then advance performs exactly two stages on a single owner; no replay', async () => {
  const f = fixture()
  const a = f.link.connection
  expect(await f.runs.start(input, a)).toEqual({ kind: 'read_requested', runId })
  expect(f.begin).toHaveBeenCalledExactlyOnceWith({
    instruction: input.instruction,
    approvedText: input.approvedText,
    signal: expect.any(AbortSignal),
  })
  expect(f.propose).not.toHaveBeenCalled()
  const foreign = owner().connection
  await expect(f.runs.advance(runId, foreign)).rejects.toMatchObject(rejected)
  expect(f.runs.cancel(runId, foreign)).toEqual({ cancelled: false })
  expect(await f.runs.advance(runId, a)).toEqual({
    kind: 'proposal',
    runId,
    oldText: 'old',
    newText: 'new',
  })
  expect(f.propose).toHaveBeenCalledExactlyOnceWith({ ticket, signal: expect.any(AbortSignal) })
  await expect(f.runs.advance(runId, a)).rejects.toMatchObject(rejected)
  await expect(f.runs.start(input, a)).rejects.toMatchObject(rejected)
  await expect(f.runs.start({ ...input, sequence: 2 }, a)).rejects.toMatchObject(rejected)
  expect(f.begin).toHaveBeenCalledTimes(1)
  expect(f.discard).toHaveBeenCalledWith(ticket)
  expect(f.storage.get.mock.calls.every(([collection]) => collection === PROJECTS_COLLECTION)).toBe(
    true,
  )
})

test('busy start consumes sequence/UUID, wrong or uninspected project never invokes provider', async () => {
  const f = fixture()
  await f.runs.start(input, f.link.connection)
  const next = { ...input, runId: secondId, sequence: 2 }
  await expect(f.runs.start(next, f.link.connection)).rejects.toMatchObject(rejected)
  expect(f.runs.cancel(runId, f.link.connection)).toEqual({ cancelled: true })
  await expect(f.runs.start({ ...next, sequence: 3 }, f.link.connection)).rejects.toMatchObject(
    rejected,
  )
  const foreign = owner().connection
  f.rows.delete(projectId)
  await expect(f.runs.start(input, foreign)).rejects.toMatchObject(rejected)
  f.commit(false)
  await expect(
    f.runs.start({ ...input, projectId: otherProject, runId: secondId, sequence: 2 }, foreign),
  ).rejects.toMatchObject(rejected)
  expect(f.begin).toHaveBeenCalledTimes(1)
})

test('cancel pending read resolves locally, ignores late result and blocks provider until it settles', async () => {
  const read = deferred<DraftCodingReadTicket>()
  const begin = vi.fn(() => read.promise)
  const propose = vi.fn(async () => ({ oldText: 'old', newText: 'new' }))
  const discard = vi.fn()
  const f = fixture({ id: DRAFT_CODING_PROVIDER_ID, begin, propose, discard })
  const pending = f.runs.start(input, f.link.connection)
  const rejectedStart = expect(pending).rejects.toMatchObject(rejected)
  await Promise.resolve()
  expect(begin).toHaveBeenCalledOnce()
  expect(f.runs.cancel(runId, f.link.connection)).toEqual({ cancelled: true })
  await rejectedStart
  await expect(
    f.runs.start({ ...input, runId: secondId, sequence: 2 }, f.link.connection),
  ).rejects.toMatchObject(rejected)
  read.resolve(ticket)
  await Promise.resolve()
  await Promise.resolve()
  expect(discard).toHaveBeenCalledExactlyOnceWith(ticket)
  expect(propose).not.toHaveBeenCalled()
})

test('confirmation expiry, project mutation and disconnect revoke the run before advance', async () => {
  const f = fixture()
  await f.runs.start(input, f.link.connection)
  f.advanceTime(DRAFT_CODING_CONFIRM_MS)
  await expect(f.runs.advance(runId, f.link.connection)).rejects.toMatchObject(rejected)
  const next = { ...input, runId: secondId, sequence: 2 }
  await f.runs.start(next, f.link.connection)
  f.runs.committed({ ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: otherProject }] })
  f.runs.committed({
    ops: [
      {
        op: 'upsert',
        collection: PROJECTS_COLLECTION,
        entity: { ...f.rows.get(projectId)!, name: 'Changed' },
      },
    ],
  })
  await expect(f.runs.advance(secondId, f.link.connection)).rejects.toMatchObject(rejected)
  const third = { ...input, runId: '00000000-0000-4000-8000-000000000005', sequence: 3 }
  await f.runs.start(third, f.link.connection)
  f.link.close()
  await expect(f.runs.advance(third.runId, f.link.connection)).rejects.toMatchObject(rejected)
  expect(f.propose).not.toHaveBeenCalled()
})

test('proposal deadline or mismatched old text returns no proposal, no repeated calls', async () => {
  const response = deferred<{ oldText: string; newText: string }>()
  const propose = vi.fn(() => response.promise)
  const f = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin: async () => ticket,
    propose,
    discard: vi.fn(),
  })
  await f.runs.start(input, f.link.connection)
  const pending = f.runs.advance(runId, f.link.connection)
  const rejectedProposal = expect(pending).rejects.toMatchObject(rejected)
  await Promise.resolve()
  expect(propose).toHaveBeenCalledTimes(1)
  await expect(f.runs.advance(runId, f.link.connection)).rejects.toMatchObject(rejected)
  f.advanceTime(DRAFT_CODING_STAGE_MS)
  await rejectedProposal
  response.resolve({ oldText: 'wrong', newText: 'new' })
  expect(f.runs.cancel(runId, f.link.connection)).toEqual({ cancelled: false })
  const wrong = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin: async () => ticket,
    propose: async () => ({ oldText: 'wrong', newText: 'new' }),
    discard: vi.fn(),
  })
  await wrong.runs.start(input, wrong.link.connection)
  await expect(wrong.runs.advance(runId, wrong.link.connection)).rejects.toMatchObject(rejected)
})
