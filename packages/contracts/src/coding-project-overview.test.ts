import { expect, test } from 'vitest'
import {
  CODING_PROJECT_OVERVIEW_LIMIT,
  CodingProjectOverview,
  CodingProjectOverviewInput,
  codingProjectOverviewMatchesRequest,
  getCodingProjectOverview,
} from './coding-project-overview.ts'

const ids = Array.from(
  { length: CODING_PROJECT_OVERVIEW_LIMIT + 1 },
  (_, index) => '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
)
const first = ids[0]!
const second = ids[1]!

test('overview is a bounded non-replayed read of explicitly selected distinct project UUIDs', () => {
  expect(getCodingProjectOverview.name).toBe('draftCoding.projectOverview')
  expect(getCodingProjectOverview.scope).toBe('read')
  expect(getCodingProjectOverview.replay).toBe(false)
  expect(CodingProjectOverviewInput.parse({ projectIds: [second, first] })).toEqual({
    projectIds: [second, first],
  })
  expect(CodingProjectOverviewInput.safeParse({ projectIds: ids.slice(0, 8) }).success).toBe(true)
  for (const input of [
    {},
    { projectIds: [] },
    { projectIds: ids },
    { projectIds: [first, first] },
    { projectIds: ['not-a-project'] },
    { projectIds: [first, null] },
    { projectIds: first },
    { projectIds: [first], all: true },
    { projectIds: [first], runId: second },
    { projectIds: [first], path: '/private' },
  ])
    expect(CodingProjectOverviewInput.safeParse(input).success).toBe(false)
})

test('result preserves only strict per-mode status and unavailable rows, not task, identity or accounting data', () => {
  const reported = {
    projectId: second,
    kind: 'reported',
    single: { kind: 'none' },
    parallel: { kind: 'active', workers: ['begin', 'cancelled'] },
  }
  const unavailable = { projectId: first, kind: 'unavailable' }
  const response = { rows: [reported, unavailable] }
  expect(CodingProjectOverview.parse(response)).toEqual(response)
  expect(codingProjectOverviewMatchesRequest({ projectIds: [second, first] }, response)).toBe(true)
  expect(codingProjectOverviewMatchesRequest({ projectIds: [] }, { rows: [] })).toBe(false)
  expect(
    codingProjectOverviewMatchesRequest(
      { projectIds: [second, second] },
      { rows: [reported, reported] },
    ),
  ).toBe(false)
  expect(codingProjectOverviewMatchesRequest({ projectIds: [first, second] }, response)).toBe(false)
  expect(codingProjectOverviewMatchesRequest({ projectIds: [second] }, response)).toBe(false)
  expect(codingProjectOverviewMatchesRequest({ projectIds: [second, ids[2]!] }, response)).toBe(
    false,
  )
  expect(
    codingProjectOverviewMatchesRequest({ projectIds: [second, first] }, { rows: [reported] }),
  ).toBe(false)
  for (const broken of [
    { rows: [] },
    { rows: [reported, reported] },
    { rows: ids.map((projectId) => ({ projectId, kind: 'unavailable' })) },
    { rows: [{ ...reported, task: 'private' }] },
    { rows: [{ ...reported, model: 'private' }] },
    { rows: [{ ...reported, runId: first }] },
    { rows: [{ ...reported, single: { kind: 'active', phase: 'begin', tokens: 100 } }] },
    { rows: [{ ...reported, parallel: { kind: 'active', workers: ['begin'] } }] },
    { rows: [{ ...reported, parallel: { kind: 'active', workers: ['begin', 'made-up'] } }] },
    { rows: [{ projectId: first, kind: 'reported', single: { kind: 'none' } }] },
    { rows: [{ ...unavailable, single: { kind: 'none' } }] },
    { rows: [{ ...unavailable, path: '/private' }] },
    { rows: [reported], account: 'private' },
  ])
    expect(CodingProjectOverview.safeParse(broken).success).toBe(false)
  expect(
    CodingProjectOverview.safeParse({
      rows: [
        {
          projectId: first,
          kind: 'reported',
          single: { kind: 'unavailable' },
          parallel: { kind: 'unavailable' },
        },
      ],
    }).success,
  ).toBe(true)
})
