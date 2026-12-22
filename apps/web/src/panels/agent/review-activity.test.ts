import type { AgentItem, AgentSession } from '@braskit/contracts'
import { expect, test } from 'vitest'
import { recentReviewEvents, reviewSessionActivity } from './review-activity.ts'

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
