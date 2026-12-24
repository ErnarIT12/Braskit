import type { AgentItem, AgentSession } from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import {
  createReplyProof,
  latestReplacementReply,
  validReplyRows,
} from './reply-replacement-proof.ts'
import {
  beta,
  fixtureId,
  reviewRows,
  reviewSession,
  sessionId,
} from './reply-replacement-test-fixture.ts'
import { fakeProjectsSession } from '../projects/fake-session.ts'

test('only the current latest exact accepted successful turn can supply a reply', () => {
  const old = reviewRows(1, 'Earlier successful reply')
  const latest = reviewRows(4, 'Current successful reply')
  const current = reviewSession({ nextSeq: 7 })
  expect(latestReplacementReply([...old, ...latest], current)).toBe(latest[1])
  expect(latestReplacementReply(latest, current)).toBe(latest[1])
  expect(latestReplacementReply(old, current)).toBeNull()
  expect(latestReplacementReply([...old, ...latest.slice(1)], current)).toBeNull()
  expect(latestReplacementReply([...old, ...latest.slice(0, 2)], current)).toBeNull()
})

test('rejects busy, foreign, non-default or unsuccessful session state before using any reply', () => {
  const rows = reviewRows()
  const cases: Partial<AgentSession>[] = [
    { id: fixtureId(900) },
    { provider: 'codex' },
    { requested: { model: null, effort: null, permissionMode: 'workspace-write' } },
    { requested: { model: 'synthetic', effort: null, permissionMode: 'read-only' } },
    { requested: { model: null, effort: 'high', permissionMode: 'read-only' } },
    { status: 'running' },
    { status: 'interrupting' },
    { activeTurnId: rows[0]!.turnId },
    { stopPending: true, stopId: fixtureId(900) },
    { pendingRequests: 1 },
    { queue: { count: 1, paused: false } },
    { lastError: { code: 'synthetic', message: 'Failure', retryable: false } },
    { nextSeq: 5 },
  ]
  for (const patch of cases) expect(latestReplacementReply(rows, reviewSession(patch))).toBeNull()
})

test('rejects missing, duplicate, nonconsecutive, tool-derived, interrupted and malformed rows', () => {
  const rows = reviewRows()
  const [user, reply, end] = rows
  if (user?.kind !== 'user_message' || reply?.kind !== 'assistant_text' || end?.kind !== 'turn_end')
    throw Error('Unexpected fixture')
  const updateUser = [
    { ...user, delivery: 'sending' as const },
    { ...user, delivery: 'failed' as const },
    { ...user, mode: 'steer' as const },
    { ...user, parentToolCallItemId: fixtureId(901) },
  ]
  const updateReply = [
    { ...reply, parentToolCallItemId: fixtureId(901) },
    { ...reply, seq: reply.seq + 2 },
    { ...reply, turnId: fixtureId(901) },
    { ...reply, text: 'x'.repeat(20_001) },
    { ...reply, text: 'x\n'.repeat(401) },
    { ...reply, text: 'x\0' },
    { ...reply, text: '\ud800' },
  ]
  const updateEnd = [
    { ...end, outcome: 'failed' as const },
    { ...end, outcome: 'interrupted' as const },
    { ...end, error: { code: 'synthetic', message: 'Failure' } },
    { ...end, parentToolCallItemId: fixtureId(901) },
    { ...end, turnId: null },
  ]
  const extra: AgentItem = {
    ...reply,
    id: fixtureId(901),
    seq: reply.seq + 1,
    kind: 'thinking',
    text: 'Extra item in the current turn',
  }
  const bad: (readonly AgentItem[])[] = [
    [reply, end],
    [user, end],
    [user, reply],
    [user, reply, reply, end],
    [user, { ...reply, id: user.id }, end],
    [user, { ...reply, seq: user.seq }, end],
    [user, { ...reply, sessionId: beta }, end],
    [user, reply, extra, { ...end, seq: end.seq + 1 }],
    ...updateUser.map((value) => [value, reply, end]),
    ...updateReply.map((value) => [user, value, end]),
    ...updateEnd.map((value) => [user, reply, value]),
  ]
  for (const candidate of bad) expect(latestReplacementReply(candidate, reviewSession())).toBeNull()
  expect(
    latestReplacementReply(
      [user, reply, extra, { ...end, seq: end.seq + 1 }],
      reviewSession({ nextSeq: 5 }),
    ),
  ).toBeNull()
})

test('structural proof rejects unsafe sequence numbers, cross-session rows, duplicate identities and oversize pages', () => {
  const [first] = reviewRows()
  if (!first) throw Error('Expected fixture')
  expect(validReplyRows([], sessionId)).toBe(true)
  expect(validReplyRows(reviewRows(), sessionId)).toBe(true)
  for (const seq of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN])
    expect(validReplyRows([{ ...first, seq }], sessionId)).toBe(false)
  expect(validReplyRows([{ ...first, sessionId: beta }], sessionId)).toBe(false)
  expect(validReplyRows([first, { ...first, seq: 2 }], sessionId)).toBe(false)
  expect(validReplyRows([first, { ...first, id: fixtureId(999) }], sessionId)).toBe(false)
  const page = Array.from({ length: 101 }, (_, seq) => ({
    ...first,
    id: fixtureId(seq + 800),
    seq,
  }))
  expect(validReplyRows(page, sessionId)).toBe(false)
})

test('proof subscribers observe synchronous retirement and exact new snapshot identity', () => {
  const proof = createReplyProof()
  const { connection } = fakeProjectsSession([])
  const snapshot = { connection: connection.getState(), sessionId, rows: reviewRows() }
  const observed: (typeof snapshot | null)[] = []
  const detach = proof.subscribe(() => observed.push(proof.get()))
  expect(proof.get()).toBeNull()
  proof.publish(snapshot)
  expect(proof.get()).toBe(snapshot)
  proof.clear()
  expect(proof.get()).toBeNull()
  const replacement = { ...snapshot }
  proof.publish(replacement)
  expect(proof.get()).toBe(replacement)
  expect(replacement).not.toBe(snapshot)
  expect(observed).toEqual([snapshot, null, replacement])
  detach()
  const unused = vi.fn()
  proof.subscribe(unused)()
  proof.clear()
  expect(observed).toHaveLength(3)
  expect(unused).not.toHaveBeenCalled()
})
