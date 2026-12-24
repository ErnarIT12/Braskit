import { randomUUID } from 'node:crypto'
import {
  DRAFT_CODING_PROVIDER_ID,
  PROJECTS_COLLECTION,
  ParallelDraftCodingStartInput,
  type Timers,
} from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import {
  deferred,
  fixture,
  owner,
  otherProject,
  projectId,
  rejected,
} from './draft-coding-runs-test-fixture.ts'
import type {
  DraftCodingBeginResult,
  DraftCodingProvider,
  DraftCodingReadTicket,
} from './draft-coding-provider.ts'
import { createCodingAdmissionHistory } from './coding-admission-history.ts'
import {
  createParallelDraftCodingPool,
  type ParallelProviders,
} from './parallel-draft-coding-pool.ts'
import { createDraftCodingRuns } from './draft-coding-runs.ts'

const usage = { kind: 'reported', inputTokens: 11, outputTokens: 2 } as const
function lane(name: string) {
  let raw = 0
  let poison = false
  const pending: Array<() => void> = []
  const text = new Map<DraftCodingReadTicket, string>()
  const begin = vi.fn(async (input: Parameters<DraftCodingProvider['begin']>[0]) => {
    raw++
    const ticket: DraftCodingReadTicket = Object.freeze({ kind: 'draft-coding-read-ticket' })
    const wait = deferred<DraftCodingBeginResult>()
    text.set(ticket, input.approvedText)
    pending.push(() => wait.resolve({ ticket, usage }))
    try {
      return await wait.promise
    } finally {
      raw--
    }
  })
  const propose = vi.fn(async (input: Parameters<DraftCodingProvider['propose']>[0]) => ({
    proposal: { oldText: text.get(input.ticket)!, newText: name },
    usage,
  }))
  const transportAvailable = vi.fn(() => raw === 0 && !poison)
  const provider: DraftCodingProvider = {
    id: DRAFT_CODING_PROVIDER_ID,
    begin,
    propose,
    transportAvailable,
    discard: (ticket) => {
      text.delete(ticket)
    },
  }
  return {
    provider,
    begin,
    propose,
    transportAvailable,
    release: () => pending.splice(0).forEach((finish) => finish()),
    poison: () => {
      poison = true
    },
  }
}

function setup({
  cap = 2,
  alias = false,
  newId = randomUUID,
}: {
  cap?: 1 | 2
  alias?: boolean
  newId?: () => string
} = {}) {
  const a = lane('A1'),
    b = lane('A2'),
    c = lane('B1'),
    d = lane('B2')
  const lanes = [a, b, c, d] as const
  const f = fixture()
  const third = randomUUID()
  f.rows.set(third, { ...f.rows.get(projectId)!, id: third })
  const history = createCodingAdmissionHistory()
  const timers: Timers = {
    setTimeout: (cb, ms) => setTimeout(cb, ms),
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  }
  const soloLane = lane('solo')
  let pool: ReturnType<typeof createParallelDraftCodingPool>
  const solo = createDraftCodingRuns({
    provider: soloLane.provider,
    storage: f.storage,
    clock: { now: () => Date.now() },
    timers,
    isCommitted: () => true,
    admissionHistory: history,
    allowStart: () => !pool.occupied(),
  })
  const first: ParallelProviders = [a.provider, b.provider]
  const second: ParallelProviders | undefined =
    cap === 2 ? [alias ? a.provider : c.provider, d.provider] : undefined
  pool = createParallelDraftCodingPool({
    first,
    second,
    solo: soloLane.provider,
    storage: f.storage,
    clock: { now: () => Date.now() },
    timers,
    isCommitted: () => true,
    soloOccupied: () => solo.occupied() || (solo.configured() && !solo.canAdmit()),
    newId,
    history,
  })
  const link = owner(),
    foreign = owner()
  return {
    pool,
    solo,
    soloLane,
    history,
    lanes,
    a,
    b,
    c,
    d,
    third,
    f,
    link,
    foreign,
    close() {
      pool.close()
      solo.close()
      link.close()
      foreign.close()
      for (const l of lanes) l.release()
      soloLane.release()
    },
  }
}
function input(id: string, seq: number, groupId = randomUUID()) {
  return ParallelDraftCodingStartInput.parse({
    projectId: id,
    groupId,
    sequence: seq,
    approvedText: 'literal ' + id,
    tasks: [
      { instruction: 'First ' + id, acknowledged: true },
      { instruction: 'Second ' + id, acknowledged: true },
    ],
  })
}
const none = { kind: 'none' }

test('two project pairs enter four distinct transports before either returns, with exact owner, project, consent and proposal', async () => {
  const h = setup(),
    own = h.link.connection
  try {
    const a = input(projectId, 1),
      b = input(otherProject, 2)
    const pa = h.pool.start(a, own),
      pb = h.pool.start(b, own)
    await vi.waitFor(() => h.lanes.forEach((l) => expect(l.begin).toHaveBeenCalledOnce()))
    expect(h.a.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        approvedText: a.approvedText,
        instruction: a.tasks[0].instruction,
      }),
    )
    expect(h.b.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        approvedText: a.approvedText,
        instruction: a.tasks[1].instruction,
      }),
    )
    expect(h.c.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        approvedText: b.approvedText,
        instruction: b.tasks[0].instruction,
      }),
    )
    expect(h.d.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        approvedText: b.approvedText,
        instruction: b.tasks[1].instruction,
      }),
    )
    const probeCounts = h.lanes.map((l) => l.transportAvailable.mock.calls.length)
    expect(h.pool.status(projectId, own)).toEqual({ kind: 'active', workers: ['begin', 'begin'] })
    expect(h.pool.status(otherProject, own)).toEqual({
      kind: 'active',
      workers: ['begin', 'begin'],
    })
    expect(h.pool.status(projectId, h.foreign.connection)).toEqual(none)
    expect(h.pool.capacity()).toEqual({ kind: 'configured', maxGroups: 2 })
    expect(h.lanes.map((l) => l.transportAvailable.mock.calls.length)).toEqual(probeCounts)
    const third = input(h.third, 3)
    await expect(h.pool.start(third, own)).rejects.toMatchObject(rejected)
    await expect(h.pool.start(input(projectId, 1), h.foreign.connection)).rejects.toMatchObject(
      rejected,
    )
    expect(h.pool.cancel(a.groupId, 'all', h.foreign.connection)).toEqual({ cancelled: false })
    await expect(h.pool.advance(a.groupId, 'a', h.foreign.connection)).rejects.toMatchObject(
      rejected,
    )
    const soloId = randomUUID()
    await expect(
      h.solo.start(
        {
          projectId: h.third,
          runId: soloId,
          sequence: 4,
          instruction: 'solo',
          approvedText: 'solo',
          acknowledged: true,
        },
        own,
      ),
    ).rejects.toMatchObject(rejected)
    expect(h.soloLane.begin).not.toHaveBeenCalled()
    h.lanes.forEach((l) => l.release())
    expect(await pa).toMatchObject({
      groupId: a.groupId,
      workers: [{ kind: 'read_requested' }, { kind: 'read_requested' }],
    })
    expect(await pb).toMatchObject({
      groupId: b.groupId,
      workers: [{ kind: 'read_requested' }, { kind: 'read_requested' }],
    })
    h.lanes.forEach((l) => expect(l.propose).not.toHaveBeenCalled())
    expect(await h.pool.advance(a.groupId, 'a', own)).toMatchObject({
      groupId: a.groupId,
      slot: 'a',
      oldText: a.approvedText,
      newText: 'A1',
    })
    expect(await h.pool.advance(b.groupId, 'b', own)).toMatchObject({
      groupId: b.groupId,
      slot: 'b',
      oldText: b.approvedText,
      newText: 'B2',
    })
    expect(h.b.propose).not.toHaveBeenCalled()
    expect(h.c.propose).not.toHaveBeenCalled()
    expect(h.pool.cancel(a.groupId, 'b', own)).toEqual({ cancelled: true })
    expect(h.pool.status(otherProject, own)).toEqual({
      kind: 'active',
      workers: ['awaiting', 'proposal_ready'],
    })
    expect(h.pool.cancel(b.groupId, 'a', own)).toEqual({ cancelled: true })
    await expect(h.pool.start(third, own)).rejects.toMatchObject(rejected)
    await expect(h.pool.start(input(h.third, 4, soloId), own)).rejects.toMatchObject(rejected)
    expect(h.pool.occupied()).toBe(false)
  } finally {
    h.close()
  }
})

test('default or aliased second pair exposes one configured group without probing providers', () => {
  const one = setup({ cap: 1 }),
    alias = setup({ alias: true })
  try {
    for (const h of [one, alias]) {
      expect(h.pool.capacity()).toEqual({ kind: 'configured', maxGroups: 1 })
      for (const l of h.lanes) expect(l.transportAvailable).not.toHaveBeenCalled()
    }
  } finally {
    one.close()
    alias.close()
  }
})

test('draining and poisoned slot keeps its project fenced while an unrelated healthy slot still works', async () => {
  const h = setup(),
    own = h.link.connection
  try {
    const a = input(projectId, 1),
      b = input(otherProject, 3)
    const pa = h.pool.start(a, own).catch(() => null)
    await vi.waitFor(() => expect(h.a.begin).toHaveBeenCalledOnce())
    expect(h.pool.cancel(a.groupId, 'all', own)).toEqual({ cancelled: true })
    await expect(h.pool.start(input(projectId, 2), own)).rejects.toMatchObject(rejected)
    const pb = h.pool.start(b, own)
    await vi.waitFor(() => expect(h.c.begin).toHaveBeenCalledOnce())
    h.a.poison()
    h.a.release()
    h.b.release()
    await pa
    expect(h.pool.occupied()).toBe(true)
    await expect(h.pool.start(input(projectId, 4), own)).rejects.toMatchObject(rejected)
    h.c.release()
    h.d.release()
    await pb
    h.pool.cancel(b.groupId, 'all', own)
    const next = input(h.third, 5),
      pn = h.pool.start(next, own)
    await vi.waitFor(() => expect(h.c.begin).toHaveBeenCalledTimes(2))
    h.c.release()
    h.d.release()
    await pn
    expect(h.a.begin).toHaveBeenCalledOnce()
    expect(h.pool.occupied()).toBe(true)
  } finally {
    h.close()
  }
})

test('project registration ABA retires only its actual group and exact link closure retires both', async () => {
  const h = setup(),
    own = h.link.connection
  try {
    const a = input(projectId, 1),
      b = input(otherProject, 2)
    const pa = h.pool.start(a, own).catch(() => null),
      pb = h.pool.start(b, own).catch(() => null)
    await vi.waitFor(() => h.lanes.forEach((l) => expect(l.begin).toHaveBeenCalledOnce()))
    const row = h.f.rows.get(projectId)!
    h.f.rows.delete(projectId)
    h.pool.committed({ ops: [{ collection: PROJECTS_COLLECTION, op: 'remove', id: projectId }] })
    h.f.rows.set(projectId, row)
    expect(h.pool.status(projectId, own)).toEqual(none)
    expect(h.pool.status(otherProject, own)).toEqual({
      kind: 'active',
      workers: ['begin', 'begin'],
    })
    h.link.close()
    h.lanes.forEach((l) => l.release())
    expect(await pa).toBeNull()
    expect(await pb).toBeNull()
    expect(h.pool.status(otherProject, h.foreign.connection)).toEqual(none)
    await expect(h.pool.advance(a.groupId, 'a', h.foreign.connection)).rejects.toMatchObject(
      rejected,
    )
  } finally {
    h.close()
  }
})

test('outer reservation rejects reentrant start, consumes its sequence and accepts only a fresh attempt', async () => {
  const h = setup(),
    own = h.link.connection
  try {
    const a = input(projectId, 1),
      b = input(otherProject, 2)
    let nested: Promise<unknown> | undefined
    h.a.transportAvailable.mockImplementationOnce(() => {
      nested = h.pool.start(b, own).catch((e) => e)
      return true
    })
    const pa = h.pool.start(a, own)
    await vi.waitFor(() => expect(h.a.begin).toHaveBeenCalledOnce())
    expect(await nested).toMatchObject(rejected)
    expect(h.c.begin).not.toHaveBeenCalled()
    await expect(h.pool.start(b, own)).rejects.toMatchObject(rejected)
    const pb = h.pool.start(input(otherProject, 3), own)
    await vi.waitFor(() => expect(h.c.begin).toHaveBeenCalledOnce())
    h.lanes.forEach((l) => l.release())
    await Promise.all([pa, pb])
  } finally {
    h.close()
  }
})

test('duplicate generated lane IDs between active slots are rejected before either new worker starts', async () => {
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  const values = [ids[0]!, ids[1]!, ids[0]!, ids[2]!]
  const h = setup({ newId: () => values.shift() ?? randomUUID() }),
    own = h.link.connection
  try {
    const pa = h.pool.start(input(projectId, 1), own)
    await vi.waitFor(() => expect(h.a.begin).toHaveBeenCalledOnce())
    await expect(h.pool.start(input(otherProject, 2), own)).rejects.toMatchObject(rejected)
    expect(h.c.begin).not.toHaveBeenCalled()
    expect(h.d.begin).not.toHaveBeenCalled()
    h.a.release()
    h.b.release()
    await pa
  } finally {
    h.close()
  }
})

test('public start ledger is shared for mode-independent IDs, sequences and 256-attempt bound', () => {
  const history = createCodingAdmissionHistory(),
    a = owner(),
    b = owner()
  const id = randomUUID()
  expect(history.consume(a.connection, 1, id)).toBe(true)
  expect(history.consume(a.connection, 2, id)).toBe(false)
  expect(history.consume(a.connection, 2, randomUUID())).toBe(false)
  for (let seq = 3; seq <= 257; seq++)
    expect(history.consume(a.connection, seq, randomUUID())).toBe(true)
  expect(history.consume(a.connection, 258, randomUUID())).toBe(false)
  expect(history.consume(b.connection, 1, id)).toBe(true)
  a.close()
  b.close()
})

test('same owner cancels a nascent pool reservation before either worker receives outbound text', async () => {
  const h = setup(),
    own = h.link.connection
  try {
    const a = input(projectId, 1)
    let result: unknown
    h.a.transportAvailable.mockImplementationOnce(() => {
      expect(h.pool.cancel(a.groupId, 'all', h.foreign.connection)).toEqual({ cancelled: false })
      result = h.pool.cancel(a.groupId, 'a', own)
      return true
    })
    await expect(h.pool.start(a, own)).rejects.toMatchObject(rejected)
    expect(result).toEqual({ cancelled: true })
    h.lanes.forEach((l) => expect(l.begin).not.toHaveBeenCalled())
  } finally {
    h.close()
  }
})
