import { randomUUID } from 'node:crypto'
import { DRAFT_CODING_PROVIDER_ID, PROJECTS_COLLECTION, type Timers } from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import type {
  DraftCodingBeginResult,
  DraftCodingProposalResult,
  DraftCodingProvider,
  DraftCodingReadTicket,
} from './draft-coding-provider.ts'
import {
  deferred,
  fixture,
  input as soloInput,
  owner,
  projectId,
  otherProject,
  readResult,
  proposalResult,
  rejected,
} from './draft-coding-runs-test-fixture.ts'
import { createParallelDraftCodingRuns } from './parallel-draft-coding-runs.ts'

const groupId = '00000000-0000-4000-8000-000000000011'
const secondGroup = '00000000-0000-4000-8000-000000000012'
const usage = { kind: 'reported', inputTokens: 11, outputTokens: 2 } as const
const input = {
  groupId,
  sequence: 1,
  projectId,
  approvedText: 'old',
  tasks: [
    { instruction: 'Refactor this range', acknowledged: true },
    { instruction: 'Simplify this range', acknowledged: true },
  ] as [{ instruction: string; acknowledged: true }, { instruction: string; acknowledged: true }],
}

function lane(name: string) {
  let raw = false
  let poisoned = false
  const ticket: DraftCodingReadTicket = Object.freeze({ kind: 'draft-coding-read-ticket' })
  const first = deferred<DraftCodingBeginResult>()
  const next = deferred<DraftCodingProposalResult>()
  const begin = vi.fn(async () => {
    raw = true
    try {
      return await first.promise
    } finally {
      raw = false
    }
  })
  const propose = vi.fn(async () => {
    raw = true
    try {
      return await next.promise
    } finally {
      raw = false
    }
  })
  const discard = vi.fn()
  const provider: DraftCodingProvider = {
    id: DRAFT_CODING_PROVIDER_ID,
    transportAvailable: () => !raw && !poisoned,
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
    finishRead: () => first.resolve({ ticket, usage }),
    failRead: () => first.reject(Error('Synthetic lane failure')),
    finishProposal: () => next.resolve({ proposal: { oldText: 'old', newText: name }, usage }),
    poison: () => {
      poisoned = true
    },
  }
}

function setup(providers?: readonly [DraftCodingProvider, DraftCodingProvider]) {
  const a = lane('A literal')
  const b = lane('B literal')
  let pair: ReturnType<typeof createParallelDraftCodingRuns>
  const solo = fixture(undefined, () => !pair?.occupied())
  const timers: Timers = {
    setTimeout(callback, ms) {
      return setTimeout(callback, ms)
    },
    clearTimeout(handle) {
      clearTimeout(handle as NodeJS.Timeout)
    },
  }
  pair = createParallelDraftCodingRuns({
    providers: providers ?? [a.provider, b.provider],
    storage: solo.storage,
    clock: { now: () => Date.now() },
    timers,
    isCommitted: () => true,
    soloOccupied: () => solo.runs.occupied() || (solo.runs.configured() && !solo.runs.canAdmit()),
    newId: randomUUID,
  })
  return { pair, solo, a, b, link: owner() }
}
function closeAll(h: ReturnType<typeof setup>) {
  h.pair.close()
  h.solo.runs.close()
  h.link.close()
}

test('two real independent lane requests enter before either resolves; Continue and proposal scopes remain independent', async () => {
  const h = setup()
  const own = h.link.connection
  try {
    const pending = h.pair.start(input, own)
    await vi.waitFor(() => {
      expect(h.a.begin).toHaveBeenCalledTimes(1)
      expect(h.b.begin).toHaveBeenCalledTimes(1)
    })
    expect(h.a.begin).toHaveBeenCalledWith(
      expect.objectContaining({ instruction: input.tasks[0].instruction, approvedText: 'old' }),
    )
    expect(h.b.begin).toHaveBeenCalledWith(
      expect.objectContaining({ instruction: input.tasks[1].instruction, approvedText: 'old' }),
    )
    expect(h.pair.status(projectId, own)).toEqual({ kind: 'active', workers: ['begin', 'begin'] })
    expect(h.pair.status(otherProject, own)).toEqual({ kind: 'none' })
    expect(h.pair.status(projectId, owner().connection)).toEqual({ kind: 'none' })
    await expect(h.solo.runs.start(soloInput, own)).rejects.toMatchObject(rejected)
    expect(h.solo.begin).not.toHaveBeenCalled()
    h.b.finishRead()
    await vi.waitFor(() =>
      expect(h.pair.status(projectId, own)).toEqual({
        kind: 'active',
        workers: ['begin', 'awaiting'],
      }),
    )
    h.a.finishRead()
    expect(await pending).toEqual({
      groupId,
      workers: [
        { kind: 'read_requested', usage },
        { kind: 'read_requested', usage },
      ],
    })
    const pa = h.pair.advance(groupId, 'a', own)
    await vi.waitFor(() => expect(h.a.propose).toHaveBeenCalledTimes(1))
    expect(h.b.propose).not.toHaveBeenCalled()
    const pb = h.pair.advance(groupId, 'b', own)
    await vi.waitFor(() => expect(h.b.propose).toHaveBeenCalledTimes(1))
    expect(h.pair.status(projectId, own)).toEqual({
      kind: 'active',
      workers: ['propose', 'propose'],
    })
    expect(h.a.propose).toHaveBeenCalledWith(expect.objectContaining({ ticket: h.a.ticket }))
    expect(h.b.propose).toHaveBeenCalledWith(expect.objectContaining({ ticket: h.b.ticket }))
    h.b.finishProposal()
    expect(await pb).toEqual({ groupId, slot: 'b', oldText: 'old', newText: 'B literal', usage })
    expect(h.pair.status(projectId, own)).toEqual({
      kind: 'active',
      workers: ['propose', 'proposal_ready'],
    })
    h.a.finishProposal()
    expect(await pa).toEqual({ groupId, slot: 'a', oldText: 'old', newText: 'A literal', usage })
    expect(h.pair.status(projectId, own)).toEqual({ kind: 'none' })
    expect(h.pair.occupied()).toBe(false)
    await expect(h.pair.advance(groupId, 'a', own)).rejects.toMatchObject(rejected)
  } finally {
    closeAll(h)
  }
})

test('one worker may fail independently; its sibling is never retried and foreign owner cannot observe or advance', async () => {
  const h = setup()
  const own = h.link.connection
  try {
    const pending = h.pair.start(input, own)
    await vi.waitFor(() => {
      expect(h.a.begin).toHaveBeenCalledOnce()
      expect(h.b.begin).toHaveBeenCalledOnce()
    })
    expect(h.pair.cancel(groupId, 'all', owner().connection)).toEqual({ cancelled: false })
    h.a.failRead()
    h.b.finishRead()
    expect(await pending).toEqual({
      groupId,
      workers: [{ kind: 'unavailable' }, { kind: 'read_requested', usage }],
    })
    await expect(h.pair.advance(groupId, 'a', own)).rejects.toMatchObject(rejected)
    await expect(h.pair.advance(groupId, 'b', owner().connection)).rejects.toMatchObject(rejected)
    const result = h.pair.advance(groupId, 'b', own)
    await vi.waitFor(() => expect(h.b.propose).toHaveBeenCalledOnce())
    h.b.finishProposal()
    expect(await result).toMatchObject({ groupId, slot: 'b', newText: 'B literal' })
    expect(h.a.begin).toHaveBeenCalledOnce()
    expect(h.a.propose).not.toHaveBeenCalled()
    expect(h.b.begin).toHaveBeenCalledOnce()
  } finally {
    closeAll(h)
  }
})

test('local worker cancel keeps its raw lane occupied until actual settlement and lets sibling continue', async () => {
  const h = setup()
  const own = h.link.connection
  try {
    const pending = h.pair.start(input, own)
    await vi.waitFor(() => {
      expect(h.a.begin).toHaveBeenCalledOnce()
      expect(h.b.begin).toHaveBeenCalledOnce()
    })
    expect(h.pair.cancel(groupId, 'a', own)).toEqual({ cancelled: true })
    expect(h.pair.status(projectId, own)).toEqual({
      kind: 'active',
      workers: ['draining', 'begin'],
    })
    h.b.finishRead()
    expect(await pending).toEqual({
      groupId,
      workers: [{ kind: 'unavailable' }, { kind: 'read_requested', usage }],
    })
    const b = h.pair.advance(groupId, 'b', own)
    await vi.waitFor(() => expect(h.b.propose).toHaveBeenCalledOnce())
    h.b.finishProposal()
    expect(await b).toMatchObject({ newText: 'B literal' })
    expect(h.pair.occupied()).toBe(true)
    await expect(
      h.pair.start({ ...input, groupId: secondGroup, sequence: 2 }, own),
    ).rejects.toMatchObject(rejected)
    await expect(h.solo.runs.start(soloInput, own)).rejects.toMatchObject(rejected)
    expect(h.a.propose).not.toHaveBeenCalled()
    h.a.finishRead()
    await vi.waitFor(() => expect(h.pair.occupied()).toBe(false))
    expect(h.a.discard).toHaveBeenCalledExactlyOnceWith(h.a.ticket)
    expect(h.pair.status(projectId, own)).toEqual({ kind: 'none' })
  } finally {
    closeAll(h)
  }
})

test('solo admission, poisoned transports, duplicate instruction and group replay fail before either parallel request', async () => {
  const h = setup()
  const own = h.link.connection
  try {
    await h.solo.runs.start(soloInput, own)
    await expect(h.pair.start(input, own)).rejects.toMatchObject(rejected)
    expect(h.solo.runs.cancel(soloInput.runId, own)).toEqual({ cancelled: true })
    await expect(h.pair.start({ ...input, sequence: 2 }, own)).rejects.toMatchObject(rejected)
    await expect(
      h.pair.start(
        { ...input, groupId: secondGroup, sequence: 3, tasks: [input.tasks[0], input.tasks[0]] },
        own,
      ),
    ).rejects.toMatchObject(rejected)
    h.a.poison()
    await expect(
      h.pair.start({ ...input, groupId: randomUUID(), sequence: 4 }, own),
    ).rejects.toMatchObject(rejected)
    expect(h.pair.occupied()).toBe(true)
    expect(h.a.begin).not.toHaveBeenCalled()
    expect(h.b.begin).not.toHaveBeenCalled()
  } finally {
    closeAll(h)
  }
})

test('registration changes revoke both lanes and late responses cannot reveal their results', async () => {
  const h = setup()
  const own = h.link.connection
  try {
    const pending = h.pair.start(input, own)
    const denied = expect(pending).rejects.toMatchObject(rejected)
    await vi.waitFor(() => {
      expect(h.a.begin).toHaveBeenCalledOnce()
      expect(h.b.begin).toHaveBeenCalledOnce()
    })
    const old = h.solo.rows.get(projectId)!
    h.solo.rows.delete(projectId)
    h.pair.committed({ ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: projectId }] })
    await denied
    h.solo.rows.set(projectId, old)
    h.pair.committed({ ops: [{ op: 'upsert', collection: PROJECTS_COLLECTION, entity: old }] })
    expect(h.pair.status(projectId, own)).toEqual({ kind: 'none' })
    expect(h.pair.occupied()).toBe(true)
    h.a.finishRead()
    h.b.finishRead()
    await vi.waitFor(() => expect(h.pair.occupied()).toBe(false))
    expect(h.a.discard).toHaveBeenCalledExactlyOnceWith(h.a.ticket)
    expect(h.b.discard).toHaveBeenCalledExactlyOnceWith(h.b.ticket)
    await expect(h.pair.advance(groupId, 'b', own)).rejects.toMatchObject(rejected)
  } finally {
    closeAll(h)
  }
})

test('pair reserves admission before new-id callbacks; reentrant pair and solo starts cannot overwrite it', async () => {
  const a = lane('A'),
    b = lane('B')
  let pair: ReturnType<typeof createParallelDraftCodingRuns>
  const solo = fixture(undefined, () => !pair?.occupied())
  const own = owner()
  const timers: Timers = {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  }
  let competingPair: Promise<unknown> | undefined
  let competingSolo: Promise<unknown> | undefined
  pair = createParallelDraftCodingRuns({
    providers: [a.provider, b.provider],
    storage: solo.storage,
    clock: { now: () => Date.now() },
    timers,
    isCommitted: () => true,
    soloOccupied: () => solo.runs.occupied() || (solo.runs.configured() && !solo.runs.canAdmit()),
    newId: () => {
      if (!competingPair) {
        competingPair = pair
          .start({ ...input, groupId: secondGroup, sequence: 2 }, own.connection)
          .catch((error: unknown) => error)
        competingSolo = solo.runs.start(soloInput, own.connection).catch((error: unknown) => error)
      }
      return randomUUID()
    },
  })
  try {
    const pending = pair.start(input, own.connection)
    await vi.waitFor(() => {
      expect(a.begin).toHaveBeenCalledOnce()
      expect(b.begin).toHaveBeenCalledOnce()
    })
    expect(await competingPair).toMatchObject(rejected)
    expect(await competingSolo).toMatchObject(rejected)
    expect(solo.begin).not.toHaveBeenCalled()
    a.finishRead()
    b.finishRead()
    expect(await pending).toMatchObject({
      groupId,
      workers: [{ kind: 'read_requested' }, { kind: 'read_requested' }],
    })
  } finally {
    pair.close()
    solo.runs.close()
    own.close()
  }
})

test('solo reserves before trusted transport probe so reentrant pair cannot create two extra requests', async () => {
  const a = lane('A'),
    b = lane('B')
  let pair: ReturnType<typeof createParallelDraftCodingRuns>
  let competing: Promise<unknown> | undefined
  const own = owner()
  const soloBegin = vi.fn(async () => readResult)
  const solo = fixture(
    {
      id: DRAFT_CODING_PROVIDER_ID,
      begin: soloBegin,
      propose: vi.fn(async () => proposalResult()),
      discard: vi.fn(),
      transportAvailable: () => {
        if (!competing)
          competing = pair.start(input, own.connection).catch((error: unknown) => error)
        return true
      },
    },
    () => !pair?.occupied(),
  )
  const timers: Timers = {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  }
  pair = createParallelDraftCodingRuns({
    providers: [a.provider, b.provider],
    storage: solo.storage,
    clock: { now: () => Date.now() },
    timers,
    isCommitted: () => true,
    soloOccupied: () => solo.runs.occupied() || (solo.runs.configured() && !solo.runs.canAdmit()),
    newId: randomUUID,
  })
  try {
    await expect(solo.runs.start(soloInput, own.connection)).resolves.toMatchObject({
      kind: 'read_requested',
    })
    expect(await competing).toMatchObject(rejected)
    expect(soloBegin).toHaveBeenCalledOnce()
    expect(a.begin).not.toHaveBeenCalled()
    expect(b.begin).not.toHaveBeenCalled()
  } finally {
    pair.close()
    solo.runs.close()
    own.close()
  }
})

test('registration removal and re-add during pair reservation cannot restore its authority', async () => {
  const a = lane('A'),
    b = lane('B')
  const solo = fixture()
  const own = owner()
  let pair: ReturnType<typeof createParallelDraftCodingRuns>
  let replaced = false
  const timers: Timers = {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  }
  pair = createParallelDraftCodingRuns({
    providers: [a.provider, b.provider],
    storage: solo.storage,
    clock: { now: () => Date.now() },
    timers,
    isCommitted: () => true,
    soloOccupied: () => false,
    newId: () => {
      if (!replaced) {
        replaced = true
        const row = solo.rows.get(projectId)!
        solo.rows.delete(projectId)
        pair.committed({ ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: projectId }] })
        solo.rows.set(projectId, row)
        pair.committed({ ops: [{ op: 'upsert', collection: PROJECTS_COLLECTION, entity: row }] })
      }
      return randomUUID()
    },
  })
  try {
    await expect(pair.start(input, own.connection)).rejects.toMatchObject(rejected)
    expect(a.begin).not.toHaveBeenCalled()
    expect(b.begin).not.toHaveBeenCalled()
    expect(pair.status(projectId, own.connection)).toEqual({ kind: 'none' })
    expect(pair.occupied()).toBe(false)
  } finally {
    pair.close()
    solo.runs.close()
    own.close()
  }
})

test.each(['replace', 'cancel'] as const)(
  'inner lane admission revoked by %s cannot dispatch its provider',
  async (action) => {
    const a = lane('A'),
      b = lane('B')
    const h = setup([a.provider, b.provider])
    const own = h.link.connection
    let probes = 0
    let triggered = false
    let cancelled = false
    a.provider.transportAvailable = () => {
      if (++probes === 5) {
        triggered = true
        if (action === 'cancel') {
          cancelled = h.pair.cancel(groupId, 'a', own).cancelled
        } else {
          const row = h.solo.rows.get(projectId)!
          h.solo.rows.delete(projectId)
          h.pair.committed({
            ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: projectId }],
          })
          h.solo.rows.set(projectId, row)
          h.pair.committed({
            ops: [{ op: 'upsert', collection: PROJECTS_COLLECTION, entity: row }],
          })
        }
      }
      return true
    }
    try {
      const pending = h.pair.start(input, own)
      a.finishRead()
      b.finishRead()
      if (action === 'replace') {
        await expect(pending).rejects.toMatchObject(rejected)
        expect(b.begin).not.toHaveBeenCalled()
      } else {
        expect(await pending).toMatchObject({
          groupId,
          workers: [{ kind: 'unavailable' }, { kind: 'read_requested' }],
        })
        expect(cancelled).toBe(true)
        expect(b.begin).toHaveBeenCalledOnce()
        h.pair.cancel(groupId, 'b', own)
      }
      expect(triggered).toBe(true)
      expect(a.begin).not.toHaveBeenCalled()
      expect(h.pair.occupied()).toBe(false)
    } finally {
      closeAll(h)
    }
  },
)
