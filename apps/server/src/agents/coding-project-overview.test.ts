import {
  PROJECTS_COLLECTION,
  Project,
  getCodingProjectOverview,
  type DraftCodingStatus,
  type ParallelDraftCodingStatus,
  type RpcServerMessage,
  type Scope,
} from '@braskit/contracts'
import { createRpcServer, type RpcConnection, type RpcConnectionLifetime } from '@braskit/rpc'
import { expect, test, vi } from 'vitest'
import { createCodingProjectOverview } from './coding-project-overview.ts'

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const missing = '00000000-0000-4000-8000-000000000003'
const pending = '00000000-0000-4000-8000-000000000004'
const broken = '00000000-0000-4000-8000-000000000005'
const time = '2026-01-01T00:00:00.000Z'
const project = (id: string, status: 'ok' | 'pending' = 'ok') =>
  Project.parse({
    id,
    name: 'Synthetic project',
    path: '/synthetic',
    pathKey: '/synthetic',
    addedAt: time,
    updatedAt: time,
    inspection: { status, isGitRepo: false, inspectedAt: status === 'ok' ? time : null },
  })
const none = { kind: 'none' } as const
const unavailable = { kind: 'unavailable' } as const
const reported = (
  projectId: string,
  single: DraftCodingStatus = none,
  parallel: ParallelDraftCodingStatus = unavailable,
) => ({ projectId, kind: 'reported', single, parallel })
const unknown = (projectId: string) => ({ projectId, kind: 'unavailable' })

function setup() {
  let committed = true
  let primary: RpcConnectionLifetime | undefined
  const projects = new Map<string, Project>([
    [alpha, project(alpha)],
    [beta, project(beta)],
    [pending, project(pending, 'pending')],
    [broken, project(beta)], // wrong registered identity
  ])
  const storage = {
    get: vi.fn((collection: string, id: string) =>
      collection === PROJECTS_COLLECTION ? (projects.get(id) ?? null) : null,
    ),
  }
  const single = {
    status: vi.fn((id: string, owner: RpcConnectionLifetime): DraftCodingStatus => {
      primary ??= owner
      return owner === primary && id === alpha ? { kind: 'active', phase: 'awaiting' } : none
    }),
  }
  const parallel = {
    status: vi.fn(
      (_id: string, _owner: RpcConnectionLifetime): ParallelDraftCodingStatus => unavailable,
    ),
  }
  const overview = createCodingProjectOverview({
    storage,
    single,
    parallel,
    isCommitted: () => committed,
  })
  const logger = { warn: vi.fn(), error: vi.fn() }
  const rpc = createRpcServer({
    methods: [overview.method],
    topics: [],
    position: () => 0,
    logger,
  })
  function link(scopes: Scope[]) {
    let receive: (text: string) => void = () => {}
    let disconnect: () => void = () => {}
    let next: ((message: RpcServerMessage) => void) | undefined
    let id = 0
    const wire: RpcConnection = {
      send(text) {
        const resolve = next
        next = undefined
        resolve?.(JSON.parse(text))
      },
      close() {},
      onMessage(listener) {
        receive = listener
      },
      onClose(listener) {
        disconnect = listener
      },
    }
    rpc.connect(wire, { id: 'same-session-id', scopes })
    return {
      call(params: unknown) {
        const response = new Promise<RpcServerMessage>((resolve) => {
          next = resolve
        })
        receive(
          JSON.stringify({ type: 'call', id: ++id, method: getCodingProjectOverview.name, params }),
        )
        return response
      },
      close: () => disconnect(),
    }
  }
  return {
    overview,
    storage,
    projects,
    single,
    parallel,
    logger,
    link,
    commit: (value: boolean) => {
      committed = value
    },
  }
}

test('RPC requires the same read and write scopes and rejects malformed/duplicate/oversized input without examining storage', async () => {
  const h = setup()
  for (const scopes of [[], ['read'], ['write'], ['admin']] as Scope[][]) {
    const link = h.link(scopes)
    expect(await link.call({ projectIds: [alpha] })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    })
    link.close()
  }
  const allowed = h.link(['read', 'write'])
  const tooMany = Array.from(
    { length: 9 },
    (_, index) => '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
  )
  for (const invalid of [
    {},
    { projectIds: [] },
    { projectIds: [alpha, alpha] },
    { projectIds: tooMany },
    { projectIds: [alpha, 'not-a-project'] },
    { projectIds: [alpha], path: '/private' },
  ])
    expect(await allowed.call(invalid)).toMatchObject({ ok: false, error: { code: 'bad_request' } })
  expect(h.storage.get).not.toHaveBeenCalled()
  expect(h.single.status).not.toHaveBeenCalled()
  expect(h.parallel.status).not.toHaveBeenCalled()
  expect(h.logger.error).not.toHaveBeenCalled()
})

test('exact requested order, registered inspected rows only and same transport owner despite matching session identifier', async () => {
  const h = setup()
  const first = h.link(['read', 'write'])
  const other = h.link(['read', 'write'])
  const requested = [beta, missing, alpha, pending, broken]
  expect(await first.call({ projectIds: requested })).toMatchObject({
    ok: true,
    value: {
      rows: [
        reported(beta),
        unknown(missing),
        reported(alpha, { kind: 'active', phase: 'awaiting' }),
        unknown(pending),
        unknown(broken),
      ],
    },
  })
  expect(h.single.status.mock.calls.map(([id]) => id)).toEqual([beta, alpha])
  expect(h.parallel.status.mock.calls.map(([id]) => id)).toEqual([beta, alpha])
  const owner = h.single.status.mock.calls[0]?.[1]
  expect(owner).toBeDefined()
  expect(h.single.status.mock.calls[1]?.[1]).toBe(owner)
  expect(h.parallel.status.mock.calls[0]?.[1]).toBe(owner)
  expect(h.parallel.status.mock.calls[1]?.[1]).toBe(owner)
  expect(await other.call({ projectIds: [alpha, beta] })).toMatchObject({
    ok: true,
    value: { rows: [reported(alpha), reported(beta)] },
  })
  expect(h.single.status.mock.calls[2]?.[1]).not.toBe(owner)
  expect(
    h.storage.get.mock.calls.every(
      ([collection, id]) => collection === PROJECTS_COLLECTION && requested.includes(id),
    ),
  ).toBe(true)
  expect(h.logger.error).not.toHaveBeenCalled()
})

test('missing, malformed, or throwing modes cannot leak content or invalidate unrelated registered rows', async () => {
  const h = setup()
  const first = h.link(['read', 'write'])
  h.single.status.mockImplementation((id) => {
    if (id === alpha)
      return { kind: 'active', phase: 'begin', task: 'PRIVATE_FIXTURE' } as DraftCodingStatus
    throw Error('PRIVATE_OTHER_FIXTURE')
  })
  const response = await first.call({ projectIds: [alpha, beta, missing] })
  expect(response).toMatchObject({
    ok: true,
    value: { rows: [unknown(alpha), unknown(beta), unknown(missing)] },
  })
  expect(JSON.stringify(response)).not.toContain('PRIVATE_FIXTURE')
  expect(JSON.stringify(response)).not.toContain('PRIVATE_OTHER_FIXTURE')
  expect(h.logger.error).not.toHaveBeenCalled()
  h.single.status.mockImplementation((id) =>
    id === alpha
      ? ({ kind: 'active', phase: 'begin', task: 'PRIVATE_FIXTURE' } as DraftCodingStatus)
      : none,
  )
  expect(await first.call({ projectIds: [alpha, beta] })).toMatchObject({
    ok: true,
    value: { rows: [unknown(alpha), reported(beta)] },
  })
})

test('reentrant project remove/re-register retires the entire snapshot; no later cross-registration read', async () => {
  const h = setup()
  const first = h.link(['read', 'write'])
  h.single.status.mockImplementationOnce(() => {
    const original = h.projects.get(alpha)
    if (!original) throw Error('Missing test registration')
    h.projects.delete(alpha)
    h.overview.committed({ ops: [{ op: 'remove', collection: PROJECTS_COLLECTION, id: alpha }] })
    h.projects.set(alpha, original)
    h.overview.committed({
      ops: [{ op: 'upsert', collection: PROJECTS_COLLECTION, entity: project(alpha) }],
    })
    return { kind: 'active', phase: 'begin' }
  })
  expect(await first.call({ projectIds: [alpha, beta] })).toMatchObject({
    ok: true,
    value: { rows: [unknown(alpha), unknown(beta)] },
  })
  expect(h.single.status).toHaveBeenCalledTimes(1)
  expect(h.parallel.status).not.toHaveBeenCalled()
  expect(h.logger.error).not.toHaveBeenCalled()
  expect(await first.call({ projectIds: [alpha, beta] })).toMatchObject({
    ok: true,
    value: { rows: [reported(alpha, { kind: 'active', phase: 'awaiting' }), reported(beta)] },
  })
})

test('uncommitted registration or lost owner cannot grant a snapshot, and multiple visible admissions are never implied', async () => {
  const h = setup()
  const first = h.link(['read', 'write'])
  h.commit(false)
  expect(await first.call({ projectIds: [alpha, beta] })).toMatchObject({
    ok: true,
    value: { rows: [unknown(alpha), unknown(beta)] },
  })
  expect(h.storage.get).not.toHaveBeenCalled()
  expect(h.single.status).not.toHaveBeenCalled()
  expect(h.parallel.status).not.toHaveBeenCalled()
  h.commit(true)
  h.parallel.status.mockImplementation((id) =>
    id === beta ? { kind: 'active', workers: ['begin', 'begin'] } : unavailable,
  )
  expect(await first.call({ projectIds: [alpha, beta] })).toMatchObject({
    ok: true,
    value: { rows: [unknown(alpha), unknown(beta)] },
  })
  let open = true
  const owner: RpcConnectionLifetime = { isOpen: () => open, onClose: () => () => {} }
  h.parallel.status.mockClear()
  h.single.status.mockImplementationOnce(() => {
    open = false
    return { kind: 'active', phase: 'begin' }
  })
  expect(
    await h.overview.method.invoke(
      { projectIds: [alpha, beta] },
      {
        connection: owner,
        session: { id: 'same-session-id', scopes: ['read', 'write'] },
      },
    ),
  ).toEqual({ rows: [unknown(alpha), unknown(beta)] })
  expect(h.parallel.status).not.toHaveBeenCalled()
  h.overview.close()
  expect(await first.call({ projectIds: [alpha, beta] })).toMatchObject({
    ok: true,
    value: { rows: [unknown(alpha), unknown(beta)] },
  })
})

test('owner closed during the last committed-state probe cannot receive a reported snapshot', async () => {
  let open = true
  let probes = 0
  let closeAt = Infinity
  const owner: RpcConnectionLifetime = { isOpen: () => open, onClose: () => () => {} }
  const overview = createCodingProjectOverview({
    storage: { get: () => project(alpha) },
    single: { status: () => ({ kind: 'active', phase: 'begin' }) },
    parallel: { status: () => unavailable },
    isCommitted: () => {
      if (++probes === closeAt) open = false
      return true
    },
  })
  const invoke = () =>
    overview.method.invoke(
      { projectIds: [alpha] },
      { connection: owner, session: { id: 'same-session-id', scopes: ['read', 'write'] } },
    )
  expect(await invoke()).toEqual({ rows: [reported(alpha, { kind: 'active', phase: 'begin' })] })
  closeAt = probes
  probes = 0
  expect(await invoke()).toEqual({ rows: [unknown(alpha)] })
  expect(open).toBe(false)
})

test('two configured distinct parallel project rows are actual reported states, never a third or mixed solo', async () => {
  const owner: RpcConnectionLifetime = { isOpen: () => true, onClose: () => () => {} }
  let epoch = {}
  let solo = false
  let mutate = false
  const active = { kind: 'active', workers: ['begin', 'awaiting'] } as const
  const parallel = {
    status: (): ParallelDraftCodingStatus => {
      if (mutate) epoch = {}
      return { kind: 'active', workers: ['begin', 'awaiting'] }
    },
  }
  const single = {
    status: (id: string): DraftCodingStatus =>
      solo && id === alpha ? { kind: 'active', phase: 'awaiting' } : none,
  }
  const create = (maxPairGroups: 1 | 2) =>
    createCodingProjectOverview({
      storage: { get: (_collection: string, id: string) => project(id) },
      single,
      parallel,
      isCommitted: () => true,
      maxPairGroups,
      activityRevision: () => epoch,
    })
  const invoke = (o: ReturnType<typeof create>, ids: string[]) =>
    o.method.invoke(
      { projectIds: ids },
      { connection: owner, session: { id: 'same-session-id', scopes: ['read', 'write'] } },
    )
  const two = create(2),
    one = create(1)
  expect(await invoke(two, [alpha, beta])).toEqual({
    rows: [
      reported(alpha, none, { kind: active.kind, workers: [...active.workers] }),
      reported(beta, none, { kind: active.kind, workers: [...active.workers] }),
    ],
  })
  expect(await invoke(one, [alpha, beta])).toEqual({ rows: [unknown(alpha), unknown(beta)] })
  expect(await invoke(two, [alpha, beta, missing])).toEqual({
    rows: [unknown(alpha), unknown(beta), unknown(missing)],
  })
  solo = true
  expect(await invoke(two, [alpha, beta])).toEqual({ rows: [unknown(alpha), unknown(beta)] })
  solo = false
  mutate = true
  expect(await invoke(two, [alpha, beta])).toEqual({ rows: [unknown(alpha), unknown(beta)] })
})
