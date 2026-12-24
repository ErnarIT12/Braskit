import {
  DRAFT_CODING_PROVIDER_ID,
  PROJECTS_COLLECTION,
  getDraftCodingStatus,
  getDraftCodingUsageSupport,
  type Scope,
} from '@braskit/contracts'
import type { RpcConnectionLifetime } from '@braskit/rpc'
import { expect, test, vi } from 'vitest'
import type {
  DraftCodingBeginResult,
  DraftCodingProposalResult,
  DraftCodingReadTicket,
} from './draft-coding-provider.ts'
import { draftCodingMethods } from './draft-coding-rpc.ts'
import { DRAFT_CODING_CONFIRM_MS, DRAFT_CODING_STAGE_MS } from './draft-coding-runs.ts'
import {
  projectId,
  otherProject,
  runId,
  secondId,
  ticket,
  readUsage,
  proposalUsage,
  readResult,
  proposalResult,
  owner,
  deferred,
  fixture,
  input,
  rejected,
} from './draft-coding-runs-test-fixture.ts'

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
  const read = deferred<DraftCodingBeginResult>()
  const begin = vi.fn(() => read.promise)
  const propose = vi.fn(async () => proposalResult())
  const discard = vi.fn()
  const f = fixture({ id: DRAFT_CODING_PROVIDER_ID, begin, propose, discard })
  const pending = f.runs.start({ ...input, reportUsage: true }, f.link.connection)
  const rejectedStart = expect(pending).rejects.toMatchObject(rejected)
  await Promise.resolve()
  expect(begin).toHaveBeenCalledOnce()
  expect(f.runs.cancel(runId, f.link.connection)).toEqual({ cancelled: true })
  await rejectedStart
  await expect(
    f.runs.start({ ...input, runId: secondId, sequence: 2 }, f.link.connection),
  ).rejects.toMatchObject(rejected)
  read.resolve(readResult)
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
  const response = deferred<DraftCodingProposalResult>()
  const propose = vi.fn(() => response.promise)
  const f = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin: async () => readResult,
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
  response.resolve(proposalResult('wrong'))
  expect(f.runs.cancel(runId, f.link.connection)).toEqual({ cancelled: false })
  const wrong = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin: async () => readResult,
    propose: async () => proposalResult('wrong'),
    discard: vi.fn(),
  })
  await wrong.runs.start(input, wrong.link.connection)
  await expect(wrong.runs.advance(runId, wrong.link.connection)).rejects.toMatchObject(rejected)
})

test('status reports actual stages only for the same registered project and exact connection, without changing valid runs', async () => {
  const read = deferred<DraftCodingBeginResult>()
  const response = deferred<DraftCodingProposalResult>()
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
  read.resolve(readResult)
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
  response.resolve(proposalResult())
  await advancing
  expect(status()).toEqual(absent)
  expect(discard).toHaveBeenCalledWith(ticket)
  expect(begin).toHaveBeenCalledOnce()
  expect(propose).toHaveBeenCalledOnce()
})

test('only the original scope may see cancelled draining transport, and project registration mutation permanently hides it', async () => {
  const read = deferred<DraftCodingBeginResult>()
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
  read.resolve(readResult)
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
  const read = deferred<DraftCodingBeginResult>()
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
  read.resolve(readResult)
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

test('the explicit free usage capability and opt-in report exactly two separate stages; legacy wire shape remains unchanged', async () => {
  const f = fixture()
  const a = f.link.connection
  const usageSupport = draftCodingMethods(f.runs).find(
    (entry) => entry.name === getDraftCodingUsageSupport.name,
  )!
  expect(usageSupport.scope).toBe('read')
  expect(
    await usageSupport.invoke(
      {},
      {
        connection: a,
        session: { id: 'readonly', scopes: ['read'] },
      },
    ),
  ).toEqual({ supported: true })
  expect(f.begin).not.toHaveBeenCalled()
  expect(f.propose).not.toHaveBeenCalled()

  expect(await f.runs.start({ ...input, reportUsage: true }, a)).toEqual({
    kind: 'read_requested',
    runId,
    usage: readUsage,
  })
  expect(f.propose).not.toHaveBeenCalled()
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'active', phase: 'awaiting' })
  await expect(f.runs.advance(runId, owner().connection)).rejects.toMatchObject(rejected)
  expect(await f.runs.advance(runId, a)).toEqual({
    kind: 'proposal',
    runId,
    oldText: 'old',
    newText: 'new',
    usage: proposalUsage,
  })
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
  expect(f.begin).toHaveBeenCalledTimes(1)
  expect(f.propose).toHaveBeenCalledTimes(1)
  expect(await f.runs.start({ ...input, runId: secondId, sequence: 2 }, a)).toEqual({
    kind: 'read_requested',
    runId: secondId,
  })
  expect(await f.runs.advance(secondId, a)).toEqual({
    kind: 'proposal',
    runId: secondId,
    oldText: 'old',
    newText: 'new',
  })
})

test('registry independently rejects invalid or ambiguous measurement without rejecting a valid edit', async () => {
  const badReport = { kind: 'reported', inputTokens: -1, outputTokens: 2 } as const
  const f = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin: async () => ({ ticket, usage: badReport }),
    propose: async () => ({
      proposal: { oldText: 'old', newText: 'new' },
      get usage(): never {
        throw new Error('private invalid measurement')
      },
    }),
    discard: vi.fn(),
  })
  const a = f.link.connection
  expect(await f.runs.start({ ...input, reportUsage: true }, a)).toEqual({
    kind: 'read_requested',
    runId,
    usage: { kind: 'unavailable' },
  })
  expect(await f.runs.advance(runId, a)).toEqual({
    kind: 'proposal',
    runId,
    oldText: 'old',
    newText: 'new',
    usage: { kind: 'unavailable' },
  })
})

test('a late or reentrant measurement cannot resurrect a cancelled read ticket or timer', async () => {
  let revoke: () => void = () => {}
  const discard = vi.fn()
  const propose = vi.fn()
  const f = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin: async () => ({
      ticket,
      get usage() {
        revoke()
        return readUsage
      },
    }),
    propose,
    discard,
  })
  const a = f.link.connection
  revoke = () => {
    f.runs.cancel(runId, a)
  }
  await expect(f.runs.start({ ...input, reportUsage: true }, a)).rejects.toMatchObject(rejected)
  expect(f.handles.size).toBe(0)
  expect(discard).toHaveBeenCalledExactlyOnceWith(ticket)
  expect(propose).not.toHaveBeenCalled()
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
})

test.each(['throw', 'cancel'] as const)(
  'an unreadable or reentrant returned ticket kind (%s) is discarded before assignment or measurement',
  async (mode) => {
    let revoke: () => void = () => {}
    let kindReads = 0
    const injected: DraftCodingReadTicket = Object.freeze({
      get kind(): 'draft-coding-read-ticket' {
        kindReads++
        if (mode === 'throw') throw new Error('private malformed ticket')
        revoke()
        return 'draft-coding-read-ticket'
      },
    })
    const discard = vi.fn()
    const propose = vi.fn()
    const report = vi.fn(() => readUsage)
    const f = fixture({
      id: DRAFT_CODING_PROVIDER_ID,
      begin: async () => ({
        ticket: injected,
        get usage() {
          return report()
        },
      }),
      propose,
      discard,
    })
    const a = f.link.connection
    revoke = () => {
      f.runs.cancel(runId, a)
    }
    await expect(f.runs.start({ ...input, reportUsage: true }, a)).rejects.toMatchObject(rejected)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(kindReads).toBe(1)
    expect(discard).toHaveBeenCalledTimes(1)
    expect(discard.mock.calls[0]?.[0]).toBe(injected)
    expect(report).not.toHaveBeenCalled()
    expect(propose).not.toHaveBeenCalled()
    expect(f.handles.size).toBe(0)
    expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
  },
)
