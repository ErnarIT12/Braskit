import type { AgentItem, AgentSession, Project } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useId, useState, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ProjectReviewUsage } from './ProjectReviewUsage.tsx'
import { ReviewRunHistory } from './ReviewRunHistory.tsx'
import { ReviewUsage } from './ReviewUsage.tsx'
import {
  filterReviewProjects,
  recentReviewEvents,
  REVIEW_SESSION_FILTERS,
  reviewSessionActivity,
  type ReviewProjectSummary,
  type ReviewSessionFilter,
} from './review-activity.ts'

function activityTimeLabel(at: string, format: Intl.DateTimeFormat): string | null {
  const timestamp = Date.parse(at)
  return Number.isFinite(timestamp) ? format.format(timestamp) : null
}

function ActivityTime({ at, label }: { at: string; label: string | null }) {
  return label === null ? null : (
    <time dateTime={at} className="text-muted">
      {label}
    </time>
  )
}

export function ReviewActivity(props: {
  activityEpoch: object
  activeActivity: RefObject<object>
  retireActivity(): void
  projectId: string | null
  currentProject: Project | null
  location: PanelWindowLocation | undefined
  connected: boolean
  status: 'loading' | 'ready' | 'unavailable'
  rows: readonly AgentSession[]
  sessionId: string | null
  events: readonly AgentItem[] | null
  projectOverview:
    | {
        summary: readonly ReviewProjectSummary[] | null
        blocked: boolean
        onToggle(source: HTMLButtonElement): boolean
        canInspect(id: string): boolean
        onInspect(id: string, source: HTMLButtonElement): void
      }
    | undefined
  batch?: ReactNode
  expanded: boolean
  filter: ReviewSessionFilter
  onFilter(filter: ReviewSessionFilter): void
  onToggle(): void
  openSession: ((id: string) => void) | null
  blockedByBatch: boolean
}) {
  const { t, i18n } = useTranslation()
  const bodyId = useId()
  const sessionHintId = useId()
  const overviewHintId = useId()
  const time = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const overview = props.projectOverview?.summary ?? null
  const sessions =
    !overview && props.expanded && props.connected && props.status === 'ready' && props.projectId
      ? reviewSessionActivity(props.rows, props.projectId, props.filter)
      : null
  const selected =
    sessions && props.sessionId
      ? props.rows.find(
          (row) =>
            row.id === props.sessionId &&
            row.projectId === props.projectId &&
            row.provider === 'openai-review',
        )
      : undefined
  const events =
    selected && props.events !== null ? recentReviewEvents(props.events, selected.id) : null
  // Transcript supplies null until this session has acknowledged the current connection.
  const latest =
    selected &&
    props.events?.findLast((row) => row.sessionId === selected.id && row.kind === 'turn_end')
  const usageScope =
    selected?.status === 'idle' &&
    selected.projectId === props.currentProject?.id &&
    props.currentProject?.inspection.status === 'ok' &&
    selected.activeTurnId === null &&
    !selected.stopPending &&
    latest?.kind === 'turn_end' &&
    latest.outcome === 'success' &&
    latest.turnId &&
    latest.seq + 1 === selected.nextSeq
      ? { projectId: selected.projectId, sessionId: selected.id, turnId: latest.turnId }
      : null

  return (
    <section
      className="shrink-0 border-b border-border px-3 py-2"
      aria-label={t('panel.activity.title')}
    >
      <Button
        variant="ghost"
        size="sm"
        className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
        aria-expanded={props.expanded}
        aria-controls={props.expanded ? bodyId : undefined}
        onClick={props.onToggle}
      >
        {t('panel.activity.title')}
      </Button>
      {props.expanded && (
        <div
          id={bodyId}
          className="max-h-40 space-y-2 overflow-auto px-1 py-2 text-xs wrap-anywhere"
        >
          {props.connected && props.status === 'ready' && props.projectOverview && (
            <>
              <Button
                variant={overview === null ? 'ghost' : 'secondary'}
                size="sm"
                className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
                aria-pressed={overview !== null}
                aria-disabled={props.projectOverview.blocked || undefined}
                aria-describedby={props.projectOverview.blocked ? overviewHintId : undefined}
                onClick={(event) => {
                  if (props.projectOverview?.onToggle(event.currentTarget)) props.retireActivity()
                }}
              >
                {t('panel.activity.overview.toggle')}
              </Button>
              {props.projectOverview.blocked && (
                <p id={overviewHintId} role="status" className="text-muted">
                  {t('panel.activity.overview.hold')}
                </p>
              )}
            </>
          )}
          {!overview &&
            props.connected &&
            props.status === 'ready' &&
            props.currentProject &&
            props.currentProject.id === props.projectId &&
            props.currentProject.inspection.status === 'ok' && (
              <ProjectReviewUsage
                key={`usage:${props.currentProject.id}:${props.sessionId ?? ''}`}
                project={props.currentProject}
                activityEpoch={props.activityEpoch}
                activeActivity={props.activeActivity}
                location={props.location}
              />
            )}
          {!props.connected ? (
            <p>{t('panel.activity.disconnected')}</p>
          ) : props.status === 'unavailable' ? (
            <p>{t('panel.activity.unavailable')}</p>
          ) : props.status === 'loading' ? (
            <p>{t('panel.agent.loading')}</p>
          ) : overview && props.projectOverview ? (
            <ProjectReviewOverview
              projects={overview}
              canInspect={props.projectOverview.canInspect}
              inspect={props.projectOverview.onInspect}
            />
          ) : !sessions ? (
            <p>{t('panel.activity.chooseProject')}</p>
          ) : !sessions.hasSessions ? (
            <p>{t('panel.activity.noSessions')}</p>
          ) : (
            <>
              <label className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>{t('panel.activity.filter.label')}</span>
                <select
                  className="min-w-0 max-w-full rounded-(--bk-radius) border border-border bg-surface p-1 focus-visible:outline-2 focus-visible:outline-accent"
                  value={props.filter}
                  onChange={(event) => {
                    const filter = REVIEW_SESSION_FILTERS.find(
                      (option) => option === event.target.value,
                    )
                    if (filter) props.onFilter(filter)
                  }}
                >
                  {REVIEW_SESSION_FILTERS.map((option) => (
                    <option key={option} value={option}>
                      {t(`panel.activity.filter.${option}`)}
                    </option>
                  ))}
                </select>
              </label>
              <p aria-live="polite" className={sessions.rows.length > 0 ? 'sr-only' : 'text-muted'}>
                {sessions.rows.length > 0
                  ? t('panel.activity.filter.shown', { shown: sessions.rows.length })
                  : t('panel.activity.filter.noMatch')}
              </p>
              {props.blockedByBatch && sessions.rows.length > 0 && (
                <p id={sessionHintId} role="status" className="text-muted">
                  {t('panel.activity.batchDraftHold')}
                </p>
              )}
              {sessions.rows.length > 0 && (
                <ul className="space-y-1" aria-label={t('panel.activity.sessions')}>
                  {sessions.rows.map((row) => {
                    const session = t('panel.activity.sessionId', { id: row.id.slice(0, 8) })
                    const status = t(`panel.agent.state.${row.status}`)
                    const at = activityTimeLabel(row.at, time)
                    const name = [`${t('panel.activity.openSession')}: ${session}`, status, at]
                      .filter(Boolean)
                      .join(', ')
                    return (
                      <li
                        key={row.id}
                        aria-current={row.id === props.sessionId ? 'true' : undefined}
                      >
                        <button
                          type="button"
                          disabled={!props.openSession}
                          aria-label={name}
                          aria-disabled={props.blockedByBatch || undefined}
                          aria-describedby={props.blockedByBatch ? sessionHintId : undefined}
                          className="flex min-h-(--bk-row-height) max-w-full flex-wrap items-center gap-x-2 rounded-(--bk-radius) px-1 text-start hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
                          onClick={() => props.openSession?.(row.id)}
                        >
                          <span className="font-medium">{session}</span>
                          <span>{status}</span>
                          <ActivityTime at={row.at} label={at} />
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
              {sessions.limited && (
                <p className="text-muted">
                  {t('panel.activity.limited', { shown: sessions.rows.length })}
                </p>
              )}
              {events && events.length > 0 ? (
                <>
                  <h2 className="font-medium">
                    {t('panel.activity.eventsForSession', { id: props.sessionId?.slice(0, 8) })}
                  </h2>
                  {usageScope && selected && props.currentProject && (
                    <ReviewUsage
                      key={`${usageScope.projectId}:${usageScope.sessionId}:${usageScope.turnId}`}
                      scope={usageScope}
                      authority={selected}
                      project={props.currentProject}
                    />
                  )}
                  <ol className="space-y-1" aria-label={t('panel.activity.events')}>
                    {events.map((event) => (
                      <li key={event.id} className="flex flex-wrap gap-x-2">
                        <span>{t(`panel.activity.event.${event.label}`)}</span>
                        <ActivityTime at={event.at} label={activityTimeLabel(event.at, time)} />
                      </li>
                    ))}
                  </ol>
                </>
              ) : (
                <p className="text-muted">
                  {t(
                    !props.sessionId
                      ? 'panel.activity.pickSession'
                      : events === null
                        ? 'panel.activity.eventsUnavailable'
                        : 'panel.activity.noEvents',
                  )}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {props.expanded &&
        !overview &&
        props.connected &&
        props.status === 'ready' &&
        props.currentProject &&
        props.currentProject.id === props.projectId && (
          <ReviewRunHistory
            key={`history:${props.currentProject.id}`}
            project={props.currentProject}
            location={props.location}
            sessions={props.rows}
            openSession={props.openSession}
            blockedByBatch={props.blockedByBatch}
          />
        )}
      {props.expanded && props.batch}
    </section>
  )
}

function ProjectReviewOverview({
  projects,
  canInspect,
  inspect,
}: {
  projects: readonly ReviewProjectSummary[]
  canInspect(id: string): boolean
  inspect(id: string, source: HTMLButtonElement): void
}) {
  const { t, i18n } = useTranslation()
  const [filter, setFilter] = useState<ReviewSessionFilter>('all')
  const number = new Intl.NumberFormat(i18n.resolvedLanguage)
  const { rows, total } = filterReviewProjects(projects, filter)
  const groups = filter === 'all' ? (['active', 'attention', 'idle'] as const) : [filter]
  function label(row: ReviewProjectSummary) {
    const keys = projects
      .filter((project) => project.name === row.name)
      .map((project) => project.projectKey)
      .sort()
    return keys.length > 1
      ? t('panel.activity.overview.duplicate', {
          name: row.name,
          index: keys.indexOf(row.projectKey) + 1,
          count: keys.length,
        })
      : row.name
  }
  return (
    <section aria-label={t('panel.activity.overview.title')} className="space-y-2">
      <p className="text-muted">{t('panel.activity.overview.hint')}</p>
      {projects.length === 0 ? (
        <p>{t('panel.activity.overview.empty')}</p>
      ) : (
        <>
          <label className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{t('panel.activity.overview.filter')}</span>
            <select
              className="min-w-0 max-w-full rounded-(--bk-radius) border border-border bg-surface p-1 focus-visible:outline-2 focus-visible:outline-accent"
              value={filter}
              onChange={(event) => {
                const next = REVIEW_SESSION_FILTERS.find((option) => option === event.target.value)
                if (next) setFilter(next)
              }}
            >
              {REVIEW_SESSION_FILTERS.map((option) => (
                <option key={option} value={option}>
                  {t(`panel.activity.filter.${option}`)}
                </option>
              ))}
            </select>
          </label>
          <p
            aria-live="polite"
            className={total > rows.length || total === 0 ? 'text-muted' : 'sr-only'}
          >
            {total === 0
              ? t('panel.activity.overview.noMatch')
              : t('panel.activity.overview.count', {
                  shown: number.format(rows.length),
                  total: number.format(total),
                })}
          </p>
          {rows.length > 0 && (
            <ul className="space-y-2">
              {rows.map((row) => (
                <li key={row.projectKey} className="space-y-0.5">
                  <p className="font-medium" dir="auto">
                    {label(row)}
                  </p>
                  <dl className="flex flex-wrap gap-x-3 text-muted">
                    {groups.map((group) => (
                      <div key={group} className="flex items-baseline gap-x-1">
                        <dt>{t(`panel.activity.filter.${group}`)}</dt>
                        <dd className="tabular-nums">{number.format(row.counts[group])}</dd>
                      </div>
                    ))}
                  </dl>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
                    disabled={!canInspect(row.projectKey)}
                    aria-label={t('panel.activity.overview.inspectNamed', { name: label(row) })}
                    onClick={(event) => inspect(row.projectKey, event.currentTarget)}
                  >
                    {t('panel.activity.overview.inspect')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
