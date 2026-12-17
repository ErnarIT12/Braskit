import { AGENT_REQUESTS_COLLECTION, type AgentRequestBody } from '@braskit/contracts'
import { expect, test } from 'vitest'
import { itemId, message, setup, textItem, uuid } from '../test/observed-session.ts'

const approval: AgentRequestBody = {
  type: 'approval',
  toolName: 'fixture',
  toolCallItemId: null,
  title: 'Approve action',
  description: null,
  input: '',
  reason: null,
  blockedPath: null,
  canAllowForSession: false,
  defaultDeny: true,
}
const response = { type: 'approval', decision: 'deny', message: null, interrupt: false }

test('answers each pending request once and restores running state after the last', () => {
  const t = setup()
  const { run, observe, session, sessionId, items, effects } = t
  t.send(1)
  t.start()
  const one = uuid(4001)
  const two = uuid(4002)
  const report = (requestId: string, id: string) =>
    observe({
      type: 'request_opened',
      turnId: t.activeTurn(),
      requestId,
      itemId: id,
      body: approval,
    })
  report(one, itemId(1))
  report(two, itemId(2))
  report(two, itemId(3))
  expect(session()).toMatchObject({ status: 'awaiting_human', pendingRequests: 2 })
  expect(t.storage.list(AGENT_REQUESTS_COLLECTION)).toHaveLength(2)
  const answer = (requestId: string, value: unknown) =>
    run('agent.request.answer', { sessionId, requestId, response: value })
  expect(answer(one, { type: 'question', answers: {}, dismissed: false })).toMatchObject({
    code: 'response_mismatch',
  })
  expect(answer(one, { ...response, decision: 'allow_session' })).toMatchObject({
    code: 'mode_unsupported',
  })
  expect(answer(one, response)).toMatchObject({ status: 'accepted' })
  expect(answer(one, response)).toMatchObject({ code: 'request_not_pending' })
  expect(session()).toMatchObject({ status: 'awaiting_human', pendingRequests: 1 })
  observe({ type: 'request_closed', turnId: t.activeTurn(), requestId: two, status: 'cancelled' })
  expect(session()).toMatchObject({ status: 'running', pendingRequests: 0 })
  expect(t.storage.list(AGENT_REQUESTS_COLLECTION)).toEqual([])
  expect(items().find((item) => item.id === itemId(1))).toMatchObject({
    status: 'answered',
    response,
  })
  expect(effects.filter((effect) => effect.type === 'agent.answer')).toEqual([
    {
      type: 'agent.answer',
      lane: 'agent:' + sessionId,
      payload: { sessionId, requestId: one, response },
    },
  ])
})

test('recovers from a stall only for the active turn and retries after interruption', () => {
  const t = setup()
  const { observe, session, sessionId, run, effects, activeTurn } = t
  t.send(1)
  t.start()
  const turnId = activeTurn()
  const stall = () => observe({ type: 'stalled', turnId, phase: 'waiting', silentForMs: 25 })
  stall()
  expect(session()).toMatchObject({ status: 'stalled', stalled: { phase: 'waiting' } })
  observe({ type: 'unstalled', turnId: uuid(4999) })
  expect(session().status).toBe('stalled')
  observe({ type: 'item', item: textItem(sessionId, { turnId }) })
  expect(session()).toMatchObject({ status: 'running', stalled: null })
  stall()
  const retry = run('agent.turn.retry', { sessionId, turnId })
  expect(retry).toMatchObject({ status: 'accepted', result: { messageId: expect.any(String) } })
  expect(run('agent.turn.retry', { sessionId, turnId })).toMatchObject({ status: 'rejected' })
  expect(session()).toMatchObject({ status: 'interrupting', activeTurnId: turnId })
  expect(effects.map((effect) => effect.type)).toEqual(['agent.deliver', 'agent.interrupt'])
  t.end({ outcome: 'interrupted' })
  expect(session().activeTurnId).not.toBe(turnId)
  expect(effects.at(-1)).toMatchObject({ type: 'agent.deliver' })
})

test('a failure expires requests, fails deliveries, and pauses queued work until asked', () => {
  const t = setup()
  const { observe, session, sessionId, run, effects, activeTurn, items } = t
  t.send(1)
  t.start()
  t.accepted(1)
  const turnId = activeTurn()
  const requestId = uuid(4001)
  observe({ type: 'request_opened', turnId, itemId: itemId(1), requestId, body: approval })
  t.send(2, 'queue')
  observe({ type: 'failed', turnId, code: 'fixture', message: 'Testing', retryable: true })
  expect(session()).toMatchObject({
    status: 'error',
    activeTurnId: null,
    pendingRequests: 0,
    queue: { count: 1, paused: true },
    lastError: { code: 'fixture' },
  })
  expect(t.item(1).delivery).toBe('failed')
  expect(items().find((item) => item.id === itemId(1))).toMatchObject({ status: 'expired' })
  expect(t.turnEnds()).toMatchObject([{ outcome: 'failed', turnId }])
  expect(effects).toHaveLength(1)
  expect(run('agent.turn.retry', { sessionId, turnId })).toMatchObject({ status: 'accepted' })
  expect(effects).toHaveLength(2)
  expect(t.item(2).delivery).toBe('queued')
  expect(effects.at(-1)).not.toMatchObject({ payload: { messageId: message(1) } })
})

test('stopping interrupts a turn without automatically advancing the queue', () => {
  const t = setup()
  t.send(1)
  t.send(2, 'queue')
  t.observe({ type: 'stopped', turnId: t.activeTurn(), reason: 'user' })
  expect(t.session()).toMatchObject({
    status: 'idle',
    activeTurnId: null,
    queue: { paused: true, count: 1 },
  })
  expect(t.turnEnds()).toMatchObject([{ outcome: 'interrupted' }])
  expect(t.item(2).delivery).toBe('queued')
  expect(t.effects).toHaveLength(1)
})

test('does not advance queued work when a completion races with a stop', () => {
  const t = setup()
  t.send(1)
  t.send(2, 'queue')
  const turnId = t.activeTurn()
  t.run('agent.session.stop', { sessionId: t.sessionId })
  t.end()
  expect(t.session()).toMatchObject({
    status: 'interrupting',
    activeTurnId: null,
    stopPending: true,
  })
  expect(t.turnEnds()).toMatchObject([{ outcome: 'interrupted' }])
  expect(t.run('agent.turn.retry', { sessionId: t.sessionId, turnId })).toMatchObject({
    code: 'session_busy',
  })
  expect(t.effects.map((effect) => effect.type)).toEqual(['agent.deliver', 'agent.stop'])
  const { stopId } = t.session()
  expect(stopId).toBeTypeOf('string')
  t.observe({ type: 'stopped', turnId, stopId: uuid(4400), reason: 'user' })
  expect(t.session()).toMatchObject({ stopPending: true, stopId })
  t.observe({ type: 'stopped', turnId, stopId, reason: 'user' })
  expect(t.session()).toMatchObject({ status: 'idle', queue: { paused: true, count: 1 } })
  expect(t.session().stopPending).toBeUndefined()
  expect(t.item(2).delivery).toBe('queued')
})

test('ignores stale lifecycle observations after an explicit retry starts a fresh turn', () => {
  const t = setup()
  t.send(1)
  t.start()
  const turnId = t.activeTurn()
  const failed = {
    type: 'failed',
    turnId,
    code: 'fixture',
    message: 'Testing',
    retryable: true,
  } as const
  t.observe(failed)
  expect(t.run('agent.turn.retry', { sessionId: t.sessionId, turnId })).toMatchObject({
    status: 'accepted',
  })
  t.start()
  const replacement = t.activeTurn()
  expect(replacement).not.toBe(turnId)
  t.observe(failed)
  t.observe({ type: 'stopped', turnId, reason: 'user' })
  t.observe({
    type: 'request_opened',
    turnId,
    itemId: itemId(5),
    requestId: uuid(4100),
    body: approval,
  })
  expect(t.session()).toMatchObject({
    activeTurnId: replacement,
    status: 'running',
    pendingRequests: 0,
    lastError: null,
  })
  expect(t.turnEnds()).toHaveLength(1)
})
