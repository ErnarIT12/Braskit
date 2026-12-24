import { expect, test } from 'vitest'
import {
  ParallelDraftCodingAdvanceResult,
  ParallelDraftCodingSlot,
  ParallelDraftCodingStartInput,
  ParallelDraftCodingStatus,
  ParallelDraftCodingWorkerPhase,
  ParallelDraftCodingWorkerResult,
  advanceParallelDraftCoding,
  cancelParallelDraftCoding,
  getParallelDraftCodingAvailability,
  getParallelDraftCodingProjectCapacity,
  getParallelDraftCodingStatus,
  startParallelDraftCoding,
} from './parallel-draft-coding.ts'
import { DraftCodingStageUsage } from './draft-coding.ts'

const projectId = '00000000-0000-4000-8000-000000000001'
const groupId = '00000000-0000-4000-8000-000000000002'
const start = {
  projectId,
  groupId,
  sequence: 1,
  approvedText: ' const old = "😀";\n',
  tasks: [
    { instruction: 'Propose one approach', acknowledged: true },
    { instruction: 'Propose another approach', acknowledged: true },
  ],
}

test('parallel methods are explicit, separately named, non-replayed and limited to exactly two approved workers', () => {
  for (const [method, name] of [
    [getParallelDraftCodingAvailability, 'draftCoding.parallelAvailability'],
    [getParallelDraftCodingStatus, 'draftCoding.parallelStatus'],
  ] as const) {
    expect(method.name).toBe(name)
    expect(method.scope).toBe('read')
    expect(method.replay).toBe(false)
  }
  for (const [method, name] of [
    [startParallelDraftCoding, 'draftCoding.parallelStart'],
    [advanceParallelDraftCoding, 'draftCoding.parallelAdvance'],
    [cancelParallelDraftCoding, 'draftCoding.parallelCancel'],
  ] as const) {
    expect(method.name).toBe(name)
    expect(method.scope).toBe('write')
    expect(method.replay).toBe(false)
  }
  expect(ParallelDraftCodingStartInput.parse(start)).toEqual(start)
  for (const change of [
    { groupId: 'not-a-group' },
    { projectId: 'other-project' },
    { sequence: 0 },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
    { approvedText: 'x'.repeat(2_001) },
    { approvedText: '' },
    { approvedText: 'x\0y' },
    { tasks: [start.tasks[0]] },
    { tasks: [start.tasks[0], start.tasks[0]] },
    {
      tasks: [
        start.tasks[0],
        { instruction: '  ' + start.tasks[0]!.instruction + '\n', acknowledged: true },
      ],
    },
    { tasks: [...start.tasks, start.tasks[0]] },
    { tasks: [start.tasks[0], { ...start.tasks[1], acknowledged: false }] },
    { tasks: [start.tasks[0], { instruction: 'x'.repeat(1_001), acknowledged: true }] },
    { tasks: [start.tasks[0], { ...start.tasks[1], path: '/private' }] },
    { tasks: [start.tasks[0], { ...start.tasks[1], approvedText: 'other file' }] },
    { provider: 'other' },
    { credentials: 'private' },
    { model: 'other' },
    { cwd: '/private' },
    { reportUsage: true },
  ])
    expect(ParallelDraftCodingStartInput.safeParse({ ...start, ...change }).success).toBe(false)
  expect(getParallelDraftCodingAvailability.params.parse({})).toEqual({})
  expect(getParallelDraftCodingAvailability.params.safeParse({ projectId }).success).toBe(false)
  expect(
    getParallelDraftCodingAvailability.result.safeParse({ configured: true, quota: 100 }).success,
  ).toBe(false)
  expect(ParallelDraftCodingSlot.parse('a')).toBe('a')
  expect(ParallelDraftCodingSlot.parse('b')).toBe('b')
  expect(advanceParallelDraftCoding.params.parse({ groupId, slot: 'a' })).toEqual({
    groupId,
    slot: 'a',
  })
  expect(advanceParallelDraftCoding.params.safeParse({ groupId, slot: 'all' }).success).toBe(false)
  expect(
    advanceParallelDraftCoding.params.safeParse({ groupId, slot: 'b', approvedText: 'other' })
      .success,
  ).toBe(false)
  expect(cancelParallelDraftCoding.params.parse({ groupId, slot: 'all' })).toEqual({
    groupId,
    slot: 'all',
  })
})

test('worker reports are positional, independent and exact; malformed usage cannot erase a valid proposal', () => {
  const usage = { kind: 'reported', inputTokens: 0, outputTokens: 17 }
  const first = { kind: 'read_requested', usage }
  const second = { kind: 'unavailable' }
  expect(startParallelDraftCoding.result.parse({ groupId, workers: [first, second] })).toEqual({
    groupId,
    workers: [first, second],
  })
  for (const workers of [
    [first],
    [first, second, first],
    [first, { ...second, usage }],
    [first, { kind: 'proposal_ready' }],
    [{ ...first, instruction: 'private' }, second],
  ])
    expect(startParallelDraftCoding.result.safeParse({ groupId, workers }).success).toBe(false)
  const proposal = { groupId, slot: 'b', oldText: 'old', newText: 'new' }
  expect(ParallelDraftCodingAdvanceResult.parse({ ...proposal, usage })).toEqual({
    ...proposal,
    usage,
  })
  for (const bad of [
    undefined,
    null,
    {},
    { kind: 'reported', inputTokens: -1, outputTokens: 2 },
    { kind: 'reported', inputTokens: 1, outputTokens: 10_000_001 },
    { kind: 'reported', inputTokens: 1, outputTokens: 2, model: 'private' },
  ]) {
    expect(DraftCodingStageUsage.safeParse(bad).success).toBe(false)
    expect(ParallelDraftCodingWorkerResult.parse({ kind: 'read_requested', usage: bad })).toEqual({
      kind: 'read_requested',
      usage: { kind: 'unavailable' },
    })
    expect(ParallelDraftCodingAdvanceResult.parse({ ...proposal, usage: bad })).toEqual({
      ...proposal,
      usage: { kind: 'unavailable' },
    })
  }
  expect(ParallelDraftCodingWorkerResult.parse({ kind: 'read_requested' })).toEqual({
    kind: 'read_requested',
    usage: { kind: 'unavailable' },
  })
  expect(ParallelDraftCodingAdvanceResult.parse(proposal)).toEqual({
    ...proposal,
    usage: { kind: 'unavailable' },
  })
  expect(
    ParallelDraftCodingAdvanceResult.safeParse({ ...proposal, oldText: 'new', usage }).success,
  ).toBe(false)
  expect(
    ParallelDraftCodingAdvanceResult.safeParse({ ...proposal, slot: 'other', usage }).success,
  ).toBe(false)
  expect(
    ParallelDraftCodingAdvanceResult.safeParse({ ...proposal, path: '/private', usage }).success,
  ).toBe(false)
})

test('parallel status is only a fixed two-worker phase snapshot without content, group identity or historical claims', () => {
  expect(getParallelDraftCodingStatus.params.parse({ projectId })).toEqual({ projectId })
  expect(getParallelDraftCodingStatus.params.safeParse({ projectId, groupId }).success).toBe(false)
  for (const phase of [
    'begin',
    'awaiting',
    'propose',
    'draining',
    'unavailable',
    'proposal_ready',
    'cancelled',
  ]) {
    expect(ParallelDraftCodingWorkerPhase.parse(phase)).toBe(phase)
    expect(
      ParallelDraftCodingStatus.parse({ kind: 'active', workers: [phase, 'awaiting'] }),
    ).toEqual({
      kind: 'active',
      workers: [phase, 'awaiting'],
    })
  }
  for (const status of [
    { kind: 'none', groupId },
    { kind: 'active', groupId, workers: ['begin', 'awaiting'] },
    { kind: 'active', workers: ['begin'] },
    { kind: 'active', workers: ['begin', 'awaiting', 'propose'] },
    { kind: 'active', workers: ['complete', 'begin'] },
    { kind: 'active', workers: [{ phase: 'begin', tokens: 0 }, 'awaiting'] },
    { kind: 'unavailable', cost: 0 },
  ])
    expect(ParallelDraftCodingStatus.safeParse(status).success).toBe(false)
  expect(ParallelDraftCodingStatus.parse({ kind: 'none' })).toEqual({ kind: 'none' })
  expect(ParallelDraftCodingStatus.parse({ kind: 'unavailable' })).toEqual({ kind: 'unavailable' })
})

test('configured project-group capacity is a distinct strict nonreplaying read, not quota or idle status', () => {
  const m = getParallelDraftCodingProjectCapacity
  expect(m.name).toBe('draftCoding.parallelProjectCapacity')
  expect(m.scope).toBe('read')
  expect(m.replay).toBe(false)
  expect(m.params.parse({})).toEqual({})
  expect(m.params.safeParse({ projectId }).success).toBe(false)
  for (const value of [
    { kind: 'unavailable' },
    { kind: 'configured', maxGroups: 1 },
    { kind: 'configured', maxGroups: 2 },
  ])
    expect(m.result.parse(value)).toEqual(value)
  for (const value of [
    { kind: 'configured', maxGroups: 0 },
    { kind: 'configured', maxGroups: 3 },
    { kind: 'configured', maxGroups: 2, free: 1 },
    { kind: 'unavailable', maxGroups: 1 },
  ])
    expect(m.result.safeParse(value).success).toBe(false)
})
