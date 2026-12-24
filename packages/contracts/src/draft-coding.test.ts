import { expect, test } from 'vitest'
import {
  DRAFT_CODING_PROVIDER_ID,
  DraftCodingInstruction,
  DraftCodingProposal,
  DraftCodingStartInput,
  DraftCodingText,
  advanceDraftCoding,
  cancelDraftCoding,
  getDraftCodingAvailability,
  getDraftCodingStatus,
  DraftCodingStatus,
  startDraftCoding,
} from './draft-coding.ts'
import { ProviderId } from './providers.ts'

const runId = '00000000-0000-4000-8000-000000000001'
const projectId = '00000000-0000-4000-8000-000000000002'
const start = {
  projectId,
  runId,
  sequence: 1,
  acknowledged: true,
  instruction: 'Replace the expression',
  approvedText: ' const old = "😀";\n',
}

test('draft coding is separately identified and cannot be used as the ordinary Agent provider', () => {
  expect(DRAFT_CODING_PROVIDER_ID).toBe('openai-draft-coding')
  expect(ProviderId.safeParse(DRAFT_CODING_PROVIDER_ID).success).toBe(false)
  expect(getDraftCodingAvailability.scope).toBe('read')
  for (const method of [startDraftCoding, advanceDraftCoding, cancelDraftCoding]) {
    expect(method.scope).toBe('write')
    expect(method.replay).toBe(false)
  }
  expect(getDraftCodingAvailability.replay).toBe(false)
  expect(DraftCodingStartInput.parse(start)).toEqual(start)
  expect(startDraftCoding.result.parse({ kind: 'read_requested', runId })).toEqual({
    kind: 'read_requested',
    runId,
  })
  expect(
    advanceDraftCoding.result.parse({
      kind: 'proposal',
      runId,
      oldText: start.approvedText,
      newText: ' const next = "😀";\n',
    }),
  ).toEqual({
    kind: 'proposal',
    runId,
    oldText: start.approvedText,
    newText: ' const next = "😀";\n',
  })
})

test('draft coding contract denies missing explicit acknowledgement, unknown authority data and invalid bounds', () => {
  for (const changed of [
    { acknowledged: undefined },
    { acknowledged: false },
    { sequence: 0 },
    { sequence: 1.5 },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
    { projectId: 'other-project' },
    { runId: 'not-a-run' },
    { cwd: '/should-not-be-sent' },
    { path: 'source.ts' },
    { model: 'anything' },
    { credentials: 'not-used' },
  ]) {
    expect(DraftCodingStartInput.safeParse({ ...start, ...changed }).success).toBe(false)
  }
  expect(advanceDraftCoding.params.safeParse({ runId, approvedText: 'new text' }).success).toBe(
    false,
  )
  expect(cancelDraftCoding.params.safeParse({ runId, projectId }).success).toBe(false)
  expect(getDraftCodingAvailability.params.safeParse({ model: 'untrusted' }).success).toBe(false)
})

test('selected and proposed text are exact visible bounded literals rather than executable or normalized payloads', () => {
  for (const value of ['', ' \t\n', 'a\0b', 'a\rb', 'x\u202ey', 'x\u200dy', '\ud800']) {
    expect(DraftCodingInstruction.safeParse(value).success).toBe(false)
    expect(DraftCodingText.safeParse(value).success).toBe(false)
  }
  expect(DraftCodingInstruction.safeParse('x'.repeat(1_001)).success).toBe(false)
  expect(DraftCodingText.safeParse('x'.repeat(2_001)).success).toBe(false)
  expect(DraftCodingText.parse(' \t😀\n')).toBe(' \t😀\n')
  expect(DraftCodingText.parse('x'.repeat(2_000)).length).toBe(2_000)
  expect(DraftCodingProposal.safeParse({ oldText: 'same', newText: 'same' }).success).toBe(false)
  expect(DraftCodingProposal.safeParse({ oldText: 'old', newText: '', path: 'a.js' }).success).toBe(
    false,
  )
  expect(
    advanceDraftCoding.result.safeParse({
      kind: 'proposal',
      runId,
      oldText: 'same',
      newText: 'same',
    }).success,
  ).toBe(false)
})

test('status is a strict non-replayed scoped snapshot without identifiers or content', () => {
  expect(getDraftCodingStatus.name).toBe('draftCoding.status')
  expect(getDraftCodingStatus.scope).toBe('read')
  expect(getDraftCodingStatus.replay).toBe(false)
  expect(getDraftCodingStatus.params.parse({ projectId })).toEqual({ projectId })
  for (const params of [
    {},
    { projectId: 'wrong' },
    { projectId, runId },
    { projectId, owner: 'user' },
  ]) {
    expect(getDraftCodingStatus.params.safeParse(params).success).toBe(false)
  }
  for (const status of [
    { kind: 'none' },
    { kind: 'unavailable' },
    { kind: 'active', phase: 'begin' },
    { kind: 'active', phase: 'awaiting' },
    { kind: 'active', phase: 'propose' },
    { kind: 'draining' },
  ])
    expect(DraftCodingStatus.parse(status)).toEqual(status)
  for (const status of [
    { kind: 'active' },
    { kind: 'active', phase: 'completed' },
    { kind: 'active', phase: 'begin', runId },
    { kind: 'active', phase: 'awaiting', approvedText: 'private' },
    { kind: 'active', phase: 'propose', cost: 0 },
    { kind: 'draining', projectId },
    { kind: 'none', provider: 'some-provider' },
    { kind: 'unavailable', path: '/private' },
    { kind: 'history', results: [] },
  ])
    expect(getDraftCodingStatus.result.safeParse(status).success).toBe(false)
})
