import type { AgentItem, AgentSession } from '@braskit/contracts'

const SESSION_LIMIT = 8
const EVENT_LIMIT = 6

export const REVIEW_SESSION_FILTERS = ['all', 'active', 'attention', 'idle'] as const
export type ReviewSessionFilter = (typeof REVIEW_SESSION_FILTERS)[number]

const STATUS_GROUP: Record<AgentSession['status'], Exclude<ReviewSessionFilter, 'all'>> = {
  idle: 'idle',
  starting: 'active',
  running: 'active',
  interrupting: 'active',
  awaiting_human: 'attention',
  stalled: 'attention',
  error: 'attention',
}

type SessionFields = Pick<
  AgentSession,
  'id' | 'projectId' | 'provider' | 'status' | 'lastActivityAt'
>

export function reviewSessionActivity(
  rows: readonly SessionFields[],
  projectId: string,
  filter: ReviewSessionFilter = 'all',
) {
  const scoped = rows.filter(
    (row) => row.projectId === projectId && row.provider === 'openai-review',
  )
  const matching =
    filter === 'all' ? scoped : scoped.filter((row) => STATUS_GROUP[row.status] === filter)
  matching.sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt))
  return {
    hasSessions: scoped.length > 0,
    rows: matching.slice(0, SESSION_LIMIT).map(({ id, status, lastActivityAt }) => ({
      id,
      status,
      at: lastActivityAt,
    })),
    limited: matching.length > SESSION_LIMIT,
  }
}

type EventLabel = 'request' | 'reply' | 'success' | 'failed' | 'interrupted'

export function recentReviewEvents(entries: readonly AgentItem[], sessionId: string) {
  const result: Array<{ id: string; at: string; label: EventLabel }> = []
  // Transcript supplies ascending sequence order. Skip auxiliary items and do not
  // copy their contents or any request/response text into the activity summary.
  for (let i = entries.length - 1; i >= 0 && result.length < EVENT_LIMIT; i--) {
    const item = entries[i]
    if (!item || item.sessionId !== sessionId) continue
    const label =
      item.kind === 'user_message'
        ? 'request'
        : item.kind === 'assistant_text'
          ? 'reply'
          : item.kind === 'turn_end'
            ? item.outcome
            : null
    if (label) result.push({ id: item.id, at: item.createdAt, label })
  }
  return result
}
