import type { CollectionState } from '@braskit/client-core'
import type { AgentItem, AgentSession, Project } from '@braskit/contracts'

const SESSION_LIMIT = 8
const EVENT_LIMIT = 6
const PROJECT_LIMIT = 8

export const REVIEW_SESSION_FILTERS = ['all', 'active', 'attention', 'idle'] as const
export type ReviewSessionFilter = (typeof REVIEW_SESSION_FILTERS)[number]

export type ReviewStatusGroup = Exclude<ReviewSessionFilter, 'all'>

const STATUS_GROUP: Record<AgentSession['status'], ReviewStatusGroup> = {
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

/** Recheck live store identities, not the eight-character label or a previously rendered row. */
export function canOpenReviewSession(
  projects: Pick<CollectionState<Project>, 'status' | 'byId' | 'ids'>,
  sessions: Pick<CollectionState<AgentSession>, 'status' | 'byId' | 'ids'>,
  projectId: string,
  id: string,
): boolean {
  if (
    projects.status !== 'ready' ||
    sessions.status !== 'ready' ||
    projects.byId[projectId]?.id !== projectId ||
    !projects.ids.includes(projectId) ||
    !sessions.ids.includes(id)
  )
    return false
  const row = sessions.byId[id]
  return row?.id === id && row.projectId === projectId && row.provider === 'openai-review'
}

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

export type ReviewProjectSummary = {
  projectKey: string
  name: string
  counts: Record<ReviewStatusGroup, number>
}

// The caller supplies the already-authorized project and Review session collections.
export function summarizeReviewProjects(
  projects: readonly Pick<Project, 'id' | 'name'>[],
  sessions: readonly Pick<AgentSession, 'projectId' | 'provider' | 'status'>[],
): ReviewProjectSummary[] {
  const names = new Map(projects.map((project) => [project.id, project.name]))
  const summaries = new Map<string, ReviewProjectSummary>()
  for (const session of sessions) {
    if (session.provider !== 'openai-review') continue
    const name = names.get(session.projectId)
    if (name === undefined) continue
    let row = summaries.get(session.projectId)
    if (!row) {
      row = { projectKey: session.projectId, name, counts: { active: 0, attention: 0, idle: 0 } }
      summaries.set(session.projectId, row)
    }
    row.counts[STATUS_GROUP[session.status]]++
  }
  return [...summaries.values()]
}

export function filterReviewProjects(
  projects: readonly ReviewProjectSummary[],
  filter: ReviewSessionFilter,
) {
  const matching = projects.filter((project) => filter === 'all' || project.counts[filter] > 0)
  matching.sort((a, b) => {
    if (filter !== 'all') {
      const difference = b.counts[filter] - a.counts[filter]
      if (difference !== 0) return difference
    }
    return (
      b.counts.active - a.counts.active ||
      b.counts.attention - a.counts.attention ||
      a.name.localeCompare(b.name) ||
      a.projectKey.localeCompare(b.projectKey)
    )
  })
  return { rows: matching.slice(0, PROJECT_LIMIT), total: matching.length }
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
