import type { AgentItem, AgentSession, Project } from '@braskit/contracts'
import { expect, test } from 'vitest'
import {
  canOpenReviewSession,
  filterReviewProjects,
  recentReviewEvents,
  reviewSessionActivity,
  summarizeReviewProjects,
} from './review-activity.ts'

const at = '2026-12-09T10:00:00.000Z'
const base = {
  id: 'alpha',
  projectId: 'project-a',
  status: 'running',
  provider: 'openai-review',
  lastActivityAt: at,
} as const

test('projects and providers are isolated; returns only bounded safe session metadata', () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    ...base,
    id: String(i),
    lastActivityAt: new Date(Date.parse(at) + i * 1000).toISOString(),
    preview: 'sensitive prompt',
  }))
  const result = reviewSessionActivity(
    [
      ...rows,
      { ...base, id: 'other-project', projectId: 'project-b' },
      { ...base, id: 'other-provider', provider: 'codex' },
    ],
    'project-a',
  )
  expect(result.limited).toBe(true)
  expect(result.rows.map((row) => row.id)).toEqual(['8', '7', '6', '5', '4', '3', '2', '1'])
  expect(result.rows[0]).toEqual({ id: '8', status: 'running', at: rows[8]?.lastActivityAt })
})

test('exposes only recent event kinds or turn outcomes from the selected session', () => {
  const row = {
    id: 'reply',
    sessionId: 'my-session',
    turnId: null,
    seq: 1,
    createdAt: at,
    parentToolCallItemId: null,
  }
  const data: AgentItem[] = [
    { ...row, kind: 'assistant_text', text: 'reply detail' },
    {
      ...row,
      id: 'other',
      sessionId: 'other-session',
      kind: 'assistant_text',
      text: 'other detail',
    },
    { ...row, id: 'thinking', kind: 'thinking', text: 'reasoning' },
    {
      ...row,
      id: 'end',
      kind: 'turn_end',
      outcome: 'failed',
      durationMs: null,
      usage: null,
      costUsd: null,
      error: { code: 'test', message: 'private error' },
    },
  ]
  expect(recentReviewEvents(data, 'my-session')).toEqual([
    { id: 'end', at, label: 'failed' },
    { id: 'reply', at, label: 'reply' },
  ])
})

test('filters exact status groups before capping and never interprets idle as completion', () => {
  const statusRows = (
    ['starting', 'running', 'interrupting', 'awaiting_human', 'stalled', 'error'] as const
  ).map((status) => ({ ...base, id: status, status }))
  const idle = Array.from({ length: 9 }, (_, i) => ({
    ...base,
    id: `idle-${i}`,
    status: 'idle' as AgentSession['status'],
    lastActivityAt: new Date(Date.parse(at) + (i + 1) * 1000).toISOString(),
  }))
  const rows = [
    ...statusRows,
    ...idle,
    { ...base, id: 'different-project', projectId: 'project-b' },
    { ...base, id: 'different-provider', provider: 'codex' },
  ]
  expect(reviewSessionActivity(rows, 'project-a').rows.every((row) => row.status === 'idle')).toBe(
    true,
  )
  const active = reviewSessionActivity(rows, 'project-a', 'active')
  expect(active.rows.map((row) => row.id)).toEqual(['starting', 'running', 'interrupting'])
  expect(active.limited).toBe(false)
  const attention = reviewSessionActivity(rows, 'project-a', 'attention')
  expect(attention.rows.map((row) => row.id)).toEqual(['awaiting_human', 'stalled', 'error'])
  expect(reviewSessionActivity(rows, 'project-a', 'idle').limited).toBe(true)
  expect(reviewSessionActivity(idle, 'project-a', 'attention')).toEqual({
    hasSessions: true,
    rows: [],
    limited: false,
  })
  expect(reviewSessionActivity(rows, 'unknown', 'all').hasSessions).toBe(false)
})

test('aggregates only registered Review projects without copying any session information', () => {
  const projects = [
    { id: 'project-a', name: 'Alpha', path: '/fixture/private-path' },
    { id: 'project-b', name: 'Beta' },
    { id: 'project-c', name: 'No reviews' },
  ]
  const reviews = [
    { ...base, preview: 'Private fixture excerpt' },
    { ...base, projectId: 'project-b', status: 'idle' as const },
    { ...base, projectId: 'project-b', status: 'awaiting_human' as const },
    { ...base, projectId: 'project-b', status: 'error' as const },
    { ...base, projectId: 'project-c', provider: 'codex' as const },
    { ...base, projectId: 'removed-project' },
  ]
  expect(summarizeReviewProjects(projects, reviews)).toEqual([
    { projectKey: 'project-a', name: 'Alpha', counts: { active: 1, attention: 0, idle: 0 } },
    { projectKey: 'project-b', name: 'Beta', counts: { active: 0, attention: 2, idle: 1 } },
  ])
  expect(summarizeReviewProjects([], reviews)).toEqual([])
})

test('filters before limiting the overview and does not mutate its source rows', () => {
  const input = [
    { projectKey: 'idle', name: 'Idle project', counts: { active: 0, attention: 0, idle: 2 } },
    ...Array.from({ length: 9 }, (_, index) => ({
      projectKey: 'active-' + index,
      name: 'Project ' + index,
      counts: { active: index + 1, attention: 0, idle: 0 },
    })),
  ]
  const all = filterReviewProjects(input, 'all')
  expect(all.total).toBe(10)
  expect(all.rows).toHaveLength(8)
  expect(all.rows[0]?.projectKey).toBe('active-8')
  expect(filterReviewProjects(input, 'idle')).toEqual({ total: 1, rows: [input[0]] })
  expect(filterReviewProjects(input, 'attention')).toEqual({ total: 0, rows: [] })
  expect(input[0]?.projectKey).toBe('idle')
})

test('an actionable row needs two current collections and both exact registered identities', () => {
  const project = { id: 'p' } as Project
  const row = { id: 's', projectId: 'p', provider: 'openai-review' } as AgentSession
  const projects = { status: 'ready' as const, ids: ['p'], byId: { p: project } }
  const sessions = { status: 'ready' as const, ids: ['s'], byId: { s: row } }
  expect(canOpenReviewSession(projects, sessions, 'p', 's')).toBe(true)
  for (const status of ['loading', 'stale', 'error'] as const) {
    expect(canOpenReviewSession({ ...projects, status }, sessions, 'p', 's')).toBe(false)
    expect(canOpenReviewSession(projects, { ...sessions, status }, 'p', 's')).toBe(false)
  }
  expect(canOpenReviewSession({ ...projects, ids: [] }, sessions, 'p', 's')).toBe(false)
  expect(canOpenReviewSession(projects, { ...sessions, ids: [] }, 'p', 's')).toBe(false)
  expect(canOpenReviewSession(projects, { ...sessions, byId: {} }, 'p', 's')).toBe(false)
  for (const replacement of [
    { ...row, id: 'other' },
    { ...row, projectId: 'other' },
    { ...row, provider: 'codex' } as AgentSession,
  ]) {
    expect(
      canOpenReviewSession(projects, { ...sessions, byId: { s: replacement } }, 'p', 's'),
    ).toBe(false)
  }
})
