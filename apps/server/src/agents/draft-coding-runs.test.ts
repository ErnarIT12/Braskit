import {
  DRAFT_CODING_PROVIDER_ID,
  PROJECTS_COLLECTION,
  Project,
  getDraftCodingStatus,
  type Timers,
  type Scope,
} from '@braskit/contracts'
import type { RpcConnectionLifetime } from '@braskit/rpc'
import { expect, test, vi } from 'vitest'
import type { DraftCodingProvider, DraftCodingReadTicket } from './draft-coding-provider.ts'
import { draftCodingMethods } from './draft-coding-rpc.ts'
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
function fixture(provider?: DraftCodingProvider | null) {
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
    provider: provider === null ? undefined : (provider ?? adapter),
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

test('status reports actual stages only for the same registered project and exact connection, without changing valid runs', async () => {
  const read = deferred<DraftCodingReadTicket>()
  const response = deferred<{ oldText: string; newText: string }>()
  const begin = vi.fn(() => read.promise)
  const propose = vi.fn(() => response.promise)
  const discard = vi.fn()
  const f = fixture({ id: DRAFT_CODING_PROVIDER_ID, begin, propose, discard })
  const a = f.link.connection
  const b = owner().connection
  const absent = { kind: 'none' }
  const status = () => f.runs.status(projectId, a)
  expect(status()).toEqual(absent)
  const pending = f.runs.start(input, a)
  await Promise.resolve()
  const firstTimer = Array.from(f.handles.entries())
  expect(status()).toEqual({ kind: 'active', phase: 'begin' })
  expect(f.runs.status(projectId, b)).toEqual(absent)
  expect(f.runs.status(otherProject, a)).toEqual(absent)
  expect(status()).toEqual({ kind: 'active', phase: 'begin' })
  expect(Array.from(f.handles.entries())).toEqual(firstTimer)
  expect(begin).toHaveBeenCalledOnce()
  expect(propose).not.toHaveBeenCalled()
  expect(discard).not.toHaveBeenCalled()
  read.resolve(ticket)
  await pending
  const confirmationTimer = Array.from(f.handles.entries())
  expect(status()).toEqual({ kind: 'active', phase: 'awaiting' })
  expect(f.runs.status(otherProject, b)).toEqual(absent)
  expect(Array.from(f.handles.entries())).toEqual(confirmationTimer)
  expect(propose).not.toHaveBeenCalled()

  const advancing = f.runs.advance(runId, a)
  await Promise.resolve()
  expect(status()).toEqual({ kind: 'active', phase: 'propose' })
  expect(f.runs.status(projectId, b)).toEqual(absent)
  expect(propose).toHaveBeenCalledOnce()
  response.resolve({ oldText: 'old', newText: 'new' })
  await advancing
  expect(status()).toEqual(absent)
  expect(discard).toHaveBeenCalledWith(ticket)
  expect(begin).toHaveBeenCalledOnce()
  expect(propose).toHaveBeenCalledOnce()
})

test('only the original scope may see cancelled draining transport, and project registration mutation permanently hides it', async () => {
  const read = deferred<DraftCodingReadTicket>()
  const begin = vi.fn(() => read.promise)
  const f = fixture({ id: DRAFT_CODING_PROVIDER_ID, begin, propose: vi.fn(), discard: vi.fn() })
  const a = f.link.connection
  const b = owner().connection
  const pending = f.runs.start(input, a)
  const rejectedStart = expect(pending).rejects.toMatchObject(rejected)
  await Promise.resolve()
  expect(f.runs.cancel(runId, a)).toEqual({ cancelled: true })
  await rejectedStart
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'draining' })
  expect(f.runs.status(projectId, b)).toEqual({ kind: 'none' })
  expect(f.runs.status(otherProject, a)).toEqual({ kind: 'none' })
  f.runs.committed({ ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: otherProject }] })
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'draining' })

  const registration = f.rows.get(projectId)!
  f.rows.delete(projectId)
  f.runs.committed({ ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: projectId }] })
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'unavailable' })
  f.rows.set(projectId, registration)
  f.runs.committed({
    ops: [{ op: 'upsert', collection: PROJECTS_COLLECTION, entity: registration }],
  })
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
  // Retiring visibility did not release the transport latch or grant a new provider call.
  await expect(f.runs.start({ ...input, runId: secondId, sequence: 2 }, a)).rejects.toMatchObject(
    rejected,
  )
  expect(begin).toHaveBeenCalledOnce()
  read.resolve(ticket)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
})

test('a visible snapshot never extends confirmation and deadline retirement cannot remint an active run', async () => {
  const f = fixture()
  const a = f.link.connection
  await f.runs.start(input, a)
  f.now(100 + DRAFT_CODING_CONFIRM_MS - 1)
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'active', phase: 'awaiting' })
  f.now(100 + DRAFT_CODING_CONFIRM_MS) // timer has not fired yet
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
  expect(f.discard).toHaveBeenCalledWith(ticket)
  f.now(100) // same clock value cannot resurrect the retired permission
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
  expect(f.handles.size).toBe(0)
  await expect(f.runs.advance(runId, a)).rejects.toMatchObject(rejected)
  expect(f.propose).not.toHaveBeenCalled()
})

test('a snapshot of an expired pending stage exposes draining, not an active run', async () => {
  const read = deferred<DraftCodingReadTicket>()
  const f = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin: () => read.promise,
    propose: vi.fn(),
    discard: vi.fn(),
  })
  const a = f.link.connection
  const pending = f.runs.start(input, a)
  const rejectedStart = expect(pending).rejects.toMatchObject(rejected)
  await Promise.resolve()
  f.now(100 + DRAFT_CODING_STAGE_MS)
  // A foreign query cannot trigger the original run's retirement.
  expect(f.runs.status(projectId, owner().connection)).toEqual({ kind: 'none' })
  expect(f.handles.size).toBe(1)
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'draining' })
  expect(f.handles.size).toBe(0)
  await rejectedStart
  read.resolve(ticket)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
})

test('status requires a configured available server, committed registration and a live connection; read+write RPC scopes', async () => {
  const missing = fixture(null)
  expect(missing.runs.status(projectId, missing.link.connection)).toEqual({ kind: 'unavailable' })
  const f = fixture()
  const a = f.link.connection
  const method = draftCodingMethods(f.runs).find(
    (entry) => entry.name === getDraftCodingStatus.name,
  )!
  expect(method.scope).toBe('read')
  const context = (connection: RpcConnectionLifetime, scopes: readonly Scope[]) => ({
    connection,
    session: { id: 'same-session-id', scopes },
  })
  for (const scope of [['read'], ['write'], ['admin']] as const) {
    await expect(method.invoke({ projectId }, context(a, scope))).rejects.toMatchObject({
      code: 'forbidden',
    })
  }
  await f.runs.start(input, a)
  expect(await method.invoke({ projectId }, context(a, ['read', 'write']))).toEqual({
    kind: 'active',
    phase: 'awaiting',
  })
  // Even the exact same session identifier is not the same authenticated transport.
  expect(
    await method.invoke({ projectId }, context(owner().connection, ['read', 'write'])),
  ).toEqual({ kind: 'none' })
  f.commit(false)
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'unavailable' })
  f.commit(true)
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'active', phase: 'awaiting' })
  f.link.close()
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'unavailable' })
  await expect(method.invoke({ projectId }, context(a, ['read', 'write']))).rejects.toMatchObject({
    code: 'forbidden',
  })
  f.runs.close()
  expect(f.runs.status(projectId, owner().connection)).toEqual({ kind: 'unavailable' })
})
