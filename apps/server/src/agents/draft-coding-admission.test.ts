import { DRAFT_CODING_PROVIDER_ID, PROJECTS_COLLECTION } from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import type { DraftCodingBeginResult } from './draft-coding-provider.ts'
import {
  fixture,
  input,
  runId,
  secondId,
  projectId,
  otherProject,
  owner,
  readResult,
  proposalResult,
  rejected,
  deferred,
} from './draft-coding-runs-test-fixture.ts'

test('a denied or throwing host admission is consumed and never starts a provider; pure preflight does not invoke it', async () => {
  let allow = false
  let throwing = false
  const guard = vi.fn(() => {
    if (throwing) throw Error('private host error')
    return allow
  })
  const f = fixture(undefined, guard)
  const a = f.link.connection
  expect(f.runs.canAdmit()).toBe(true)
  expect(f.runs.occupied()).toBe(false)
  expect(guard).not.toHaveBeenCalled()
  await expect(f.runs.start(input, a)).rejects.toMatchObject(rejected)
  expect(f.begin).not.toHaveBeenCalled()
  allow = true
  await expect(f.runs.start(input, a)).rejects.toMatchObject(rejected)
  await expect(f.runs.start({ ...input, sequence: 2 }, a)).rejects.toMatchObject(rejected)
  expect(guard).toHaveBeenCalledTimes(1)
  throwing = true
  await expect(f.runs.start({ ...input, runId: secondId, sequence: 3 }, a)).rejects.toMatchObject(
    rejected,
  )
  expect(f.runs.occupied()).toBe(false)
  expect(f.begin).not.toHaveBeenCalled()
  throwing = false
  const thirdId = '00000000-0000-4000-8000-000000000005'
  await expect(f.runs.start({ ...input, runId: secondId, sequence: 4 }, a)).rejects.toMatchObject(
    rejected,
  )
  await expect(f.runs.start({ ...input, runId: thirdId, sequence: 5 }, a)).resolves.toEqual({
    kind: 'read_requested',
    runId: thirdId,
  })
  expect(f.begin).toHaveBeenCalledTimes(1)
  expect(f.runs.occupied()).toBe(true)
  expect(f.runs.canAdmit()).toBe(false)
  expect(f.runs.cancel(thirdId, a)).toEqual({ cancelled: true })
  expect(f.runs.occupied()).toBe(false)
  expect(f.runs.canAdmit()).toBe(true)
})

test('provider availability is strict and fail-closed, and poisoned lanes remain unoccupied but cannot admit a run', async () => {
  let available = false
  let throwing = false
  const transportAvailable = vi.fn(() => {
    if (throwing) throw Error('private transport probe failure')
    return available
  })
  const begin = vi.fn(async () => readResult)
  const propose = vi.fn(async () => proposalResult())
  const f = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin,
    propose,
    discard: vi.fn(),
    transportAvailable,
  })
  const a = f.link.connection
  expect(f.runs.configured()).toBe(true)
  expect(f.runs.occupied()).toBe(false)
  expect(f.runs.canAdmit()).toBe(false)
  await expect(f.runs.start(input, a)).rejects.toMatchObject(rejected)
  throwing = true
  expect(f.runs.canAdmit()).toBe(false)
  expect(begin).not.toHaveBeenCalled()
  throwing = false
  available = true
  expect(f.runs.canAdmit()).toBe(true)
  await expect(f.runs.start(input, a)).rejects.toMatchObject(rejected)
  await f.runs.start({ ...input, runId: secondId, sequence: 2 }, a)
  expect(f.runs.canAdmit()).toBe(false)
  expect(f.runs.occupied()).toBe(true)
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'active', phase: 'awaiting' })
  await f.runs.advance(secondId, a)
  expect(begin).toHaveBeenCalledTimes(1)
  expect(propose).toHaveBeenCalledTimes(1)
  available = false // The adapter may permanently retire its transport on unsafe cleanup.
  expect(f.runs.occupied()).toBe(false)
  expect(f.runs.canAdmit()).toBe(false)
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
})

test('cancelled raw work remains occupied until actual provider settlement, even with a positive transport probe', async () => {
  const read = deferred<DraftCodingBeginResult>()
  const begin = vi.fn(() => read.promise)
  const f = fixture({
    id: DRAFT_CODING_PROVIDER_ID,
    begin,
    propose: vi.fn(async () => proposalResult()),
    discard: vi.fn(),
    transportAvailable: () => true,
  })
  const a = f.link.connection
  const pending = f.runs.start(input, a)
  const rejectedStart = expect(pending).rejects.toMatchObject(rejected)
  await Promise.resolve()
  expect(f.runs.occupied()).toBe(true)
  expect(f.runs.cancel(runId, a)).toEqual({ cancelled: true })
  await rejectedStart
  expect(f.runs.occupied()).toBe(true)
  expect(f.runs.canAdmit()).toBe(false)
  expect(f.runs.status(projectId, a)).toEqual({ kind: 'draining' })
  read.resolve(readResult)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(f.runs.occupied()).toBe(false)
  expect(f.runs.canAdmit()).toBe(true)
  expect(begin).toHaveBeenCalledTimes(1)
})

test('a host admission cannot reopen a closing lane through synchronous reentry', async () => {
  let close: () => void = () => {}
  const f = fixture(undefined, () => {
    close()
    return true
  })
  close = () => f.runs.close()
  await expect(f.runs.start(input, f.link.connection)).rejects.toMatchObject(rejected)
  expect(f.begin).not.toHaveBeenCalled()
  expect(f.runs.occupied()).toBe(false)
  expect(f.runs.canAdmit()).toBe(false)
})

test.each(['transport', 'registration'] as const)(
  'a reentrant %s probe sees the reservation and cannot admit a competing start',
  async (origin) => {
    let f: ReturnType<typeof fixture>
    let competing: Promise<unknown> | undefined
    function challenge() {
      if (competing) return true
      expect(f.runs.occupied()).toBe(true)
      expect(f.runs.canAdmit()).toBe(false)
      competing = f.runs.start({ ...input, runId: secondId, sequence: 2 }, f.link.connection)
      void competing.catch(() => {})
      return true
    }
    const begin = vi.fn(async () => readResult)
    f = fixture({
      id: DRAFT_CODING_PROVIDER_ID,
      begin,
      propose: vi.fn(async () => proposalResult()),
      discard: vi.fn(),
      transportAvailable: origin === 'transport' ? challenge : () => true,
    })
    if (origin === 'registration') {
      f.storage.get.mockImplementationOnce((_collection, id) => {
        challenge()
        return f.rows.get(id) ?? null
      })
    }
    await expect(f.runs.start(input, f.link.connection)).resolves.toEqual({
      kind: 'read_requested',
      runId,
    })
    expect(competing).toBeDefined()
    await expect(competing).rejects.toMatchObject(rejected)
    expect(begin).toHaveBeenCalledTimes(1)
    expect(f.runs.occupied()).toBe(true)
    expect(f.runs.status(projectId, f.link.connection)).toEqual({
      kind: 'active',
      phase: 'awaiting',
    })
    expect(f.runs.cancel(runId, f.link.connection)).toEqual({ cancelled: true })
    expect(f.runs.occupied()).toBe(false)
    expect(f.runs.canAdmit()).toBe(true)
    // The reentrant attempt consumed its own sequence/ID just like any rejection.
    await expect(
      f.runs.start({ ...input, runId: secondId, sequence: 3 }, f.link.connection),
    ).rejects.toMatchObject(rejected)
    expect(begin).toHaveBeenCalledTimes(1)
    expect(f.runs.occupied()).toBe(false)
  },
)

test.each(['registration-ABA', 'cancel'] as const)(
  'a reentrant %s during the final transport probe irreversibly revokes the exact in-progress admission',
  async (mode) => {
    let f: ReturnType<typeof fixture>
    let probes = 0
    const begin = vi.fn(async () => readResult)
    const propose = vi.fn(async () => proposalResult())
    const discard = vi.fn()
    f = fixture({
      id: DRAFT_CODING_PROVIDER_ID,
      begin,
      propose,
      discard,
      transportAvailable() {
        if (++probes !== 2) return true
        const a = f.link.connection
        expect(f.runs.occupied()).toBe(true)
        expect(f.runs.canAdmit()).toBe(false)
        // Neither a foreign connection, a foreign run nor an unrelated registration can revoke it.
        expect(f.runs.cancel(runId, owner().connection)).toEqual({ cancelled: false })
        expect(f.runs.cancel(secondId, a)).toEqual({ cancelled: false })
        f.runs.committed({
          ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: otherProject }],
        })
        if (mode === 'registration-ABA') {
          const row = f.rows.get(projectId)!
          f.rows.delete(projectId)
          f.runs.committed({
            ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: projectId }],
          })
          f.rows.set(projectId, row)
          f.runs.committed({
            ops: [{ op: 'upsert', collection: PROJECTS_COLLECTION, entity: row }],
          })
        } else {
          expect(f.runs.cancel(runId, a)).toEqual({ cancelled: true })
          expect(f.runs.cancel(runId, a)).toEqual({ cancelled: false })
        }
        // It remains occupied until the old host callback actually unwinds.
        expect(f.runs.occupied()).toBe(true)
        expect(f.runs.canAdmit()).toBe(false)
        return true
      },
    })
    const a = f.link.connection
    await expect(f.runs.start(input, a)).rejects.toMatchObject(rejected)
    expect(probes).toBe(2)
    expect(begin).not.toHaveBeenCalled()
    expect(propose).not.toHaveBeenCalled()
    expect(discard).not.toHaveBeenCalled()
    expect(f.handles.size).toBe(0)
    expect(f.runs.occupied()).toBe(false)
    expect(f.runs.status(projectId, a)).toEqual({ kind: 'none' })
    expect(f.runs.canAdmit()).toBe(true)
    await expect(f.runs.start({ ...input, sequence: 2 }, a)).rejects.toMatchObject(rejected)
    expect(begin).not.toHaveBeenCalled()
    await expect(f.runs.start({ ...input, runId: secondId, sequence: 3 }, a)).resolves.toEqual({
      kind: 'read_requested',
      runId: secondId,
    })
    expect(begin).toHaveBeenCalledTimes(1)
    expect(f.runs.cancel(secondId, a)).toEqual({ cancelled: true })
  },
)

test('the very first owner probe sees the exact reservation and can revoke it before transport or storage probes', async () => {
  const f = fixture()
  const a = f.link.connection
  const isOpen = a.isOpen
  let checked = false
  a.isOpen = () => {
    if (!checked) {
      checked = true
      expect(f.runs.occupied()).toBe(true)
      expect(f.runs.canAdmit()).toBe(false)
      expect(f.runs.cancel(runId, a)).toEqual({ cancelled: true })
      expect(f.runs.occupied()).toBe(true)
    }
    return isOpen()
  }
  await expect(f.runs.start(input, a)).rejects.toMatchObject(rejected)
  expect(checked).toBe(true)
  expect(f.begin).not.toHaveBeenCalled()
  expect(f.propose).not.toHaveBeenCalled()
  expect(f.storage.get).not.toHaveBeenCalled()
  expect(f.handles.size).toBe(0)
  expect(f.runs.occupied()).toBe(false)
  expect(f.runs.canAdmit()).toBe(true)
  await expect(f.runs.start({ ...input, sequence: 2 }, a)).rejects.toMatchObject(rejected)
  expect(f.begin).not.toHaveBeenCalled()
})
