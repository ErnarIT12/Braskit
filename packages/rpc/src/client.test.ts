import { test, expect, vi } from 'vitest'
import { z } from 'zod'
import {
  defineLiveTopic,
  defineMethod,
  defineTopic,
  getProjectReviewTokenUsage,
  renameReviewSession,
  readStagedWorktreeDiff,
  type RpcClientMessage,
} from '@braskit/contracts'
import { createRpcClient } from './client.ts'
import { RpcCallError } from './errors.ts'
const def = defineMethod({
  name: 'number',
  scope: 'read',
  params: z.number().positive(),
  result: z.number(),
})
function setup(options: { callTimeoutMs?: number } = {}) {
  const logger = { warn: vi.fn(), error: vi.fn() }
  const callbacks = new Set<() => void>()
  const delays: number[] = []
  const client = createRpcClient({
    ...options,
    logger,
    timers: {
      setTimeout: (fn, ms) => {
        delays.push(ms)
        callbacks.add(fn)
        return fn
      },
      clearTimeout: (handle) => {
        for (const fn of callbacks) if (fn === handle) callbacks.delete(fn)
      },
    },
  })
  const messages: RpcClientMessage[] = []
  const attach = () => client.attach({ send: (text) => messages.push(JSON.parse(text)) })
  const receive = (msg: unknown) => client.receive(JSON.stringify(msg))
  return {
    client,
    logger,
    messages,
    attach,
    receive,
    delays,
    timers: () => callbacks.size,
    expire: () => {
      for (const fn of callbacks) fn()
    },
  }
}
test('rejects bad parameters locally', async () => {
  const h = setup()
  h.attach()
  await expect(h.client.call(def, -1)).rejects.toMatchObject({ code: 'bad_request' })
  expect(h.messages).toEqual([])
})
test.each([
  [42, true],
  ['wrong', false],
] as const)('checks response %s', async (value, valid) => {
  const h = setup()
  const call = h.client.call(def, 1)
  h.attach()
  h.client.receive('not json')
  h.receive({ type: 'result', id: h.messages[0]?.id, ok: true, value })
  if (valid) await expect(call).resolves.toBe(value)
  else await expect(call).rejects.toMatchObject({ code: 'internal' })
})
test('times out and ignores late replies', async () => {
  const h = setup()
  h.attach()
  const call = h.client.call(def, 1)
  h.expire()
  h.receive({ type: 'result', id: h.messages[0]?.id, ok: true, value: 2 })
  await expect(call).rejects.toMatchObject({ code: 'timeout' })
})
const topic = defineTopic({
  name: 'numbers',
  scope: 'read',
  params: z.number(),
  snapshot: z.number(),
  delta: z.number(),
})
const listener = () => ({ snapshot: vi.fn(), delta: vi.fn(), end: vi.fn(), resumed: vi.fn() })
test('ignores live messages on an ordinary subscription and preserves its resume position', () => {
  const h = setup()
  h.attach()
  const l = listener()
  h.client.subscribe(topic, 1, l)
  const request = h.messages[0]!
  h.receive({ type: 'snapshot', sub: request.id, seq: 5, data: 10 })
  h.receive({ type: 'live', sub: request.id, data: 99 })
  h.receive({ type: 'live', sub: request.id, data: { append: 'text' } })
  expect(l.snapshot.mock.calls).toEqual([[10, 5]])
  expect(l.delta).not.toHaveBeenCalled()
  expect(l.end).not.toHaveBeenCalled()
  h.client.detach()
  h.attach()
  expect(h.messages).toEqual([request, { ...request, resumeFrom: 5 }])
})
test('resumes each subscription from its own position', () => {
  const h = setup()
  h.attach()
  h.client.subscribe(topic, 1, listener())
  h.client.subscribe(topic, 2, listener())
  const [first, second] = h.messages
  h.receive({ type: 'snapshot', sub: first?.id, seq: 3, data: 10 })
  h.receive({ type: 'snapshot', sub: second?.id, seq: 8, data: 20 })
  h.receive({ type: 'delta', sub: first?.id, seq: 5, data: 11 })
  h.client.detach()
  h.attach()
  expect(h.messages.slice(2)).toEqual([
    { ...first, resumeFrom: 5 },
    { ...second, resumeFrom: 8 },
  ])
})
test('reattaches subscriptions before retrying the same call', async () => {
  const h = setup()
  h.attach()
  const call = h.client.call(def, 1)
  const l = listener()
  h.client.subscribe(topic, 1, l)
  const [request, sub] = h.messages
  h.client.detach()
  h.attach()
  expect(h.messages.slice(2)).toEqual([sub, request])
  h.receive({ type: 'snapshot', sub: sub?.id, seq: 0, data: 42 })
  h.client.detach()
  h.attach()
  expect(h.messages[4]).toEqual({ ...sub, resumeFrom: 0 })
  h.receive({ type: 'resumed', sub: sub?.id, from: 0 })
  for (const seq of [1, 1, 0, 2]) h.receive({ type: 'delta', sub: sub?.id, seq, data: seq })
  h.receive({ type: 'snapshot', sub: sub?.id, seq: 0, data: 3 })
  expect(l.snapshot.mock.calls).toEqual([
    [42, 0],
    [3, 0],
  ])
  expect(l.delta.mock.calls).toEqual([
    [1, 1],
    [2, 2],
  ])
  expect(l.resumed).toHaveBeenCalledWith(0)
  h.receive({ type: 'result', id: request?.id, ok: true, value: 3 })
  await expect(call).resolves.toBe(3)
})
test.each(['snapshot', 'delta', 'sub_end'])('ends and forgets subscription on %s', (type) => {
  const h = setup()
  h.attach()
  const l = listener()
  h.client.subscribe(topic, 1, l)
  h.receive({ type, sub: h.messages[0]?.id, seq: 1, data: 'invalid' })
  expect(l.end).toHaveBeenCalledWith(
    type === 'sub_end' ? undefined : expect.objectContaining({ code: 'internal' }),
  )
  h.client.detach()
  h.attach()
  expect(h.messages.filter((m) => m.type === 'subscribe')).toHaveLength(1)
})
test('unsubscribe stops delivery and dispose rejects pending calls', async () => {
  const h = setup()
  h.attach()
  const l = listener()
  h.client.subscribe(topic, 1, l)()
  expect(h.messages[1]).toEqual({ type: 'unsubscribe', id: h.messages[0]?.id })
  h.receive({ type: 'snapshot', sub: h.messages[0]?.id, seq: 1, data: 1 })
  expect(l.snapshot).not.toHaveBeenCalled()
  const call = h.client.call(def, 1)
  h.client.dispose()
  await expect(call).rejects.toMatchObject({ code: 'unavailable' })
})
test('keeps the subscription when a listener throws', () => {
  const h = setup()
  h.attach()
  const l = listener()
  const cause = new Error('store failed')
  l.snapshot.mockImplementation(() => {
    throw cause
  })
  h.client.subscribe(topic, 1, l)
  const sub = h.messages[0]?.id
  h.receive({ type: 'snapshot', sub, seq: 1, data: 1 })
  expect(h.logger.error).toHaveBeenCalledWith('RPC listener failed', { cause })
  expect(h.messages).toHaveLength(1)
  expect(l.end).not.toHaveBeenCalled()
  h.receive({ type: 'delta', sub, seq: 2, data: 2 })
  expect(l.delta).toHaveBeenCalledWith(2, 2)
})
// Answers the first subscription from inside send, like an in-process transport.
function attachSynchronously(h: ReturnType<typeof setup>) {
  h.client.attach({
    send(text) {
      const msg: RpcClientMessage = JSON.parse(text)
      h.messages.push(msg)
      if (msg.type === 'subscribe' && msg.id === 1)
        h.receive({ type: 'snapshot', sub: msg.id, seq: 1, data: 1 })
    },
  })
}
const sent = (messages: RpcClientMessage[]) => messages.map((msg) => [msg.type, msg.id])
test('sends work started by a listener during attach exactly once', () => {
  const h = setup()
  const l = listener()
  l.snapshot.mockImplementation(() => {
    h.client.subscribe(topic, 2, listener())
    void h.client.call(def, 1)
  })
  h.client.subscribe(topic, 1, l)
  attachSynchronously(h)
  expect(sent(h.messages)).toEqual([
    ['subscribe', 1],
    ['subscribe', 2],
    ['call', 3],
  ])
})
test('stops resending when a listener detaches during attach', () => {
  const h = setup()
  const l = listener()
  l.snapshot.mockImplementation(() => h.client.detach())
  h.client.subscribe(topic, 1, l)
  h.client.subscribe(topic, 2, listener())
  void h.client.call(def, 1)
  expect(() => attachSynchronously(h)).not.toThrow()
  expect(sent(h.messages)).toEqual([['subscribe', 1]])
})
test('skips work that a listener removed during attach', async () => {
  const h = setup()
  const l = listener()
  h.client.subscribe(topic, 1, l)
  const unsubscribe = h.client.subscribe(topic, 2, listener())
  const call = h.client.call(def, 1)
  l.snapshot.mockImplementation(() => {
    unsubscribe()
    h.expire()
  })
  attachSynchronously(h)
  expect(sent(h.messages)).toEqual([
    ['subscribe', 1],
    ['unsubscribe', 2],
  ])
  await expect(call).rejects.toMatchObject({ code: 'timeout' })
})
// A link whose transport fails after the client has handed it a frame.
function failingLink() {
  const attempted: RpcClientMessage[] = []
  const cause = new Error('socket closed')
  const link = {
    send(text: string) {
      attempted.push(JSON.parse(text))
      throw cause
    },
  }
  return { attempted, cause, link }
}
test('keeps a call pending when the link fails to send', async () => {
  const h = setup()
  const failing = failingLink()
  h.client.attach(failing.link)
  const call = h.client.call(def, 1)
  expect(h.logger.warn).toHaveBeenCalledWith('RPC send failed', { cause: failing.cause })
  expect(h.timers()).toBe(1)
  h.attach()
  expect(h.messages).toEqual(failing.attempted)
  h.receive({ type: 'result', id: h.messages[0]?.id, ok: true, value: 3 })
  await expect(call).resolves.toBe(3)
  expect(h.timers()).toBe(0)
})
test('does not let transport errors interrupt attach or subscriptions', () => {
  const h = setup()
  h.client.subscribe(topic, 1, listener())
  h.client.subscribe(topic, 2, listener())
  void h.client.call(def, 1)
  const failing = failingLink()
  expect(() => h.client.attach(failing.link)).not.toThrow()
  expect(sent(failing.attempted)).toEqual([
    ['subscribe', 1],
    ['subscribe', 2],
    ['call', 3],
  ])
  let unsubscribe = () => {}
  expect(() => {
    unsubscribe = h.client.subscribe(topic, 3, listener())
  }).not.toThrow()
  expect(() => unsubscribe()).not.toThrow()
  expect(sent(failing.attempted).slice(3)).toEqual([
    ['subscribe', 4],
    ['unsubscribe', 4],
  ])
})
test('names the invalid field of subscription parameters', () => {
  const h = setup()
  h.attach()
  const l = listener()
  const nested = defineTopic({
    ...topic,
    params: z.object({ filter: z.object({ limit: z.number() }) }),
  })
  h.client.subscribe(nested, { filter: { limit: 'many' as unknown as number } }, l)
  expect(l.end).toHaveBeenCalledWith({
    code: 'bad_request',
    message: expect.stringContaining('filter.limit'),
  })
  expect(h.messages).toEqual([])
})
test('rejects subscription parameters that cannot be serialized', () => {
  const h = setup()
  const l = listener()
  const loose = defineTopic({ ...topic, params: z.unknown() })
  const cyclic: Record<string, unknown> = {}
  cyclic['k'.repeat(600)] = cyclic
  expect(() => h.client.subscribe(loose, cyclic, l)).not.toThrow()
  expect(l.end).toHaveBeenCalledWith({ code: 'bad_request', message: expect.any(String) })
  expect(l.end.mock.calls[0]?.[0].message).toHaveLength(500)
  h.client.subscribe(topic, 1, listener())
  expect(() => h.attach()).not.toThrow()
  expect(sent(h.messages)).toEqual([['subscribe', 2]])
})
test('rejects with the code, message and data of a failed reply', async () => {
  const h = setup()
  h.attach()
  const call = h.client.call(def, 1)
  const error = { code: 'rejected', message: 'Declined', data: { reason: 'busy' } }
  h.receive({ type: 'result', id: h.messages[0]?.id, ok: false, error })
  await expect(call).rejects.toBeInstanceOf(RpcCallError)
  await expect(call).rejects.toMatchObject(error)
  expect(h.timers()).toBe(0)
})
test('clears the timer once the reply arrives', async () => {
  const h = setup()
  h.attach()
  const call = h.client.call(def, 1)
  expect(h.timers()).toBe(1)
  h.receive({ type: 'result', id: h.messages[0]?.id, ok: true, value: 2 })
  expect(h.timers()).toBe(0)
  await expect(call).resolves.toBe(2)
})
test.each([
  [{}, 30_000],
  [{ callTimeoutMs: 5 }, 5],
])('arms the call timer from options %o', (options, delay) => {
  const h = setup(options)
  void h.client.call(def, 1)
  expect(h.delays).toEqual([delay])
})
test('clears pending timers on dispose', async () => {
  const h = setup()
  const call = h.client.call(def, 1)
  h.client.dispose()
  expect(h.timers()).toBe(0)
  await expect(call).rejects.toMatchObject({ code: 'unavailable' })
})
test('passes the error of sub_end to the listener', () => {
  const h = setup()
  h.attach()
  const l = listener()
  h.client.subscribe(topic, 1, l)
  const error = { code: 'forbidden', message: 'Forbidden' }
  h.receive({ type: 'sub_end', sub: h.messages[0]?.id, error })
  expect(l.end).toHaveBeenCalledWith(error)
})
test('refuses new work after dispose', async () => {
  const h = setup()
  h.client.dispose()
  h.attach()
  await expect(h.client.call(def, 1)).rejects.toMatchObject({ code: 'unavailable' })
  const l = listener()
  h.client.subscribe(topic, 1, l)
  expect(l.end).toHaveBeenCalledWith({ code: 'unavailable', message: expect.any(String) })
  expect(h.messages).toEqual([])
  expect(h.timers()).toBe(0)
})

test('live previews require a new snapshot on every connection and have no resume cursor', () => {
  const h = setup()
  const feed = defineLiveTopic({
    name: 'preview',
    scope: 'read',
    params: z.string(),
    snapshot: z.string(),
    live: z.string(),
  })
  const snapshot = vi.fn(),
    live = vi.fn(),
    end = vi.fn()
  h.attach()
  h.client.subscribeLive(feed, 'session', { snapshot, live, end })
  const request = h.messages[0]!
  const sub = request.id
  h.receive({ type: 'live', sub, data: 'ahead of snapshot' })
  h.receive({ type: 'snapshot', sub, seq: 5, data: 'prefix' })
  h.receive({ type: 'live', sub, data: 'next' })
  h.client.detach()
  h.attach()
  h.receive({ type: 'live', sub, data: 'stale' })
  h.receive({ type: 'snapshot', sub, seq: 1, data: '' })
  h.receive({ type: 'live', sub, data: 'new' })
  expect(h.messages).toEqual([request, request])
  expect(snapshot.mock.calls).toEqual([
    ['prefix', 5],
    ['', 1],
  ])
  expect(live.mock.calls).toEqual([['next'], ['new']])
  h.receive({ type: 'live', sub, data: { invalid: true } })
  expect(end).toHaveBeenCalledWith({ code: 'internal', message: 'Internal error' })
  expect(h.messages.at(-1)).toEqual({ type: 'unsubscribe', id: sub })
})

const oneLinkMethod = defineMethod({
  name: 'finite-read',
  scope: 'read',
  replay: false,
  params: z.number(),
  result: z.number(),
})

test('a non-replaying read made offline does not send or retain a timer', async () => {
  const h = setup()
  await expect(h.client.call(oneLinkMethod, 0)).rejects.toMatchObject({ code: 'unavailable' })
  h.attach()
  expect(h.messages).toEqual([])
  expect(h.timers()).toBe(0)
})

test.each(['detach', 'replace'] as const)(
  'non-replaying reads do not cross a link %s',
  async (kind) => {
    const h = setup()
    h.attach()
    const stale = h.client.call(oneLinkMethod, 1)
    const regular = h.client.call(def, 2)
    const [oldRead, oldRegular] = h.messages
    if (kind === 'detach') h.client.detach()
    h.attach()
    await expect(stale).rejects.toMatchObject({ code: 'unavailable' })
    expect(h.messages).toEqual([oldRead, oldRegular, oldRegular])
    h.receive({ type: 'result', id: oldRead?.id, ok: true, value: 999 })
    h.receive({ type: 'result', id: oldRegular?.id, ok: true, value: 2 })
    await expect(regular).resolves.toBe(2)
    expect(h.timers()).toBe(0)
    const current = h.client.call(oneLinkMethod, 3)
    h.receive({ type: 'result', id: h.messages.at(-1)?.id, ok: true, value: 3 })
    await expect(current).resolves.toBe(3)
  },
)

test.each(['detach', 'replace'] as const)(
  'an explicit staged diff read is not replayed after link %s',
  async (kind) => {
    const h = setup()
    const params = { worktreeId: '00000000-0000-4000-8000-000000000001' }
    await expect(h.client.call(readStagedWorktreeDiff, params)).rejects.toMatchObject({
      code: 'unavailable',
    })
    h.attach()
    expect(h.messages).toEqual([])
    const old = h.client.call(readStagedWorktreeDiff, params)
    const request = h.messages[0]!
    if (kind === 'detach') h.client.detach()
    h.attach()
    await expect(old).rejects.toMatchObject({ code: 'unavailable' })
    expect(h.messages).toEqual([request])
    expect(h.timers()).toBe(0)
    const current = h.client.call(readStagedWorktreeDiff, params)
    const next = h.messages[1]!
    expect(next.id).not.toBe(request.id)
    h.receive({ type: 'result', id: request.id, ok: true, value: { text: 'old' } })
    h.receive({ type: 'result', id: next.id, ok: true, value: { text: 'new' } })
    await expect(current).resolves.toEqual({ text: 'new' })
    expect(h.timers()).toBe(0)
  },
)

const projectScope = { projectId: '00000000-0000-4000-8000-000000000001' }
const projectMeasurement = {
  kind: 'reported',
  contributingSessions: 1,
  inputTokens: 0,
  outputTokens: 7,
  validForMs: 1_000,
} as const

test.each(['detach', 'replace'] as const)(
  'project usage requires an explicit read on the current link after %s',
  async (kind) => {
    const h = setup()
    await expect(h.client.call(getProjectReviewTokenUsage, projectScope)).rejects.toMatchObject({
      code: 'unavailable',
    })
    h.attach()
    expect(h.messages).toEqual([])
    const previous = h.client.call(getProjectReviewTokenUsage, projectScope)
    const request = h.messages[0]!
    if (kind === 'detach') h.client.detach()
    h.attach()
    await expect(previous).rejects.toMatchObject({ code: 'unavailable' })
    expect(h.messages).toEqual([request])
    expect(h.timers()).toBe(0)

    const current = h.client.call(getProjectReviewTokenUsage, projectScope)
    const next = h.messages[1]!
    expect(next.id).not.toBe(request.id)
    h.receive({ type: 'result', id: request.id, ok: true, value: projectMeasurement })
    expect(h.timers()).toBe(1)
    h.receive({ type: 'result', id: next.id, ok: true, value: { kind: 'unavailable' } })
    await expect(current).resolves.toEqual({ kind: 'unavailable' })
    expect(h.timers()).toBe(0)
  },
)

test('project usage accepts measured zero and rejects malformed or overbroad snapshots', async () => {
  const h = setup()
  h.attach()
  const read = (value: unknown) => {
    const call = h.client.call(getProjectReviewTokenUsage, projectScope)
    h.receive({ type: 'result', id: h.messages.at(-1)!.id, ok: true, value })
    return call
  }
  await expect(read(projectMeasurement)).resolves.toEqual(projectMeasurement)
  for (const invalid of [
    { kind: 'unavailable', inputTokens: 0 },
    { ...projectMeasurement, costUsd: 0 },
    { ...projectMeasurement, contributingSessions: 0 },
    { ...projectMeasurement, contributingSessions: 33 },
    { ...projectMeasurement, inputTokens: 320_000_001 },
    { ...projectMeasurement, outputTokens: -1 },
    { ...projectMeasurement, validForMs: 0 },
    { ...projectMeasurement, validForMs: 300_001 },
  ]) {
    await expect(read(invalid)).rejects.toMatchObject({ code: 'internal' })
  }
  expect(h.timers()).toBe(0)
})

test('a failed non-replaying send never retries or logs transport details', async () => {
  const h = setup()
  h.client.attach({
    send: () => {
      throw Error('private synthetic cause')
    },
  })
  await expect(h.client.call(oneLinkMethod, 0)).rejects.toMatchObject({ code: 'unavailable' })
  h.attach()
  expect(h.messages).toEqual([])
  expect(h.logger.warn).not.toHaveBeenCalled()
  expect(h.timers()).toBe(0)
})

test.each(['detach', 'replace'] as const)(
  'an explicit Review rename never replays across link %s',
  async (kind) => {
    const h = setup()
    const params = {
      projectId: '00000000-0000-4000-8000-000000000001',
      sessionId: '00000000-0000-4000-8000-000000000002',
      expectedTitle: null,
      expectedTitleRevision: 0,
      title: 'Name',
    }
    await expect(h.client.call(renameReviewSession, params)).rejects.toMatchObject({
      code: 'unavailable',
    })
    h.attach()
    expect(h.messages).toEqual([])
    const old = h.client.call(renameReviewSession, params)
    const first = h.messages[0]!
    if (kind === 'detach') h.client.detach()
    h.attach()
    await expect(old).rejects.toMatchObject({ code: 'unavailable' })
    expect(h.messages).toEqual([first])
    expect(h.timers()).toBe(0)
    const current = h.client.call(renameReviewSession, params)
    const next = h.messages[1]!
    expect(next.id).not.toBe(first.id)
    const value = {
      projectId: params.projectId,
      sessionId: params.sessionId,
      title: params.title,
      position: 10,
    }
    h.receive({ type: 'result', id: first.id, ok: true, value: { ...value, position: 9 } })
    h.receive({ type: 'result', id: next.id, ok: true, value })
    await expect(current).resolves.toEqual(value)
    expect(h.timers()).toBe(0)
  },
)
