import type { CollectionState } from '@braskit/client-core'
import {
  listReviewBatches,
  projectsTopic,
  RECENT_REVIEW_BATCH_LIMIT,
  ReviewBatchHistory,
  type AgentSession,
  type Project,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession } from '../../providers.tsx'

type Lease = Readonly<{ scope: object }>
type Value = ReviewBatchHistory | { kind: 'loading' }
type View = { lease: Lease; value: Value }
const unavailable = (): ReviewBatchHistory => ({ kind: 'unavailable' })

function registered(
  state: Pick<CollectionState<Project>, 'status' | 'ids' | 'byId'>,
  projectId: string,
) {
  return (
    state.status === 'ready' &&
    state.ids.includes(projectId) &&
    state.byId[projectId]?.id === projectId
  )
}

/** Read-only, explicitly requested history of actual accepted pairs, for the selected project. */
export function ReviewRunHistory({
  project,
  location,
  sessions,
  openSession,
  blockedByBatch,
}: {
  project: Pick<Project, 'id' | 'name'>
  location: PanelWindowLocation | undefined
  sessions: readonly Pick<AgentSession, 'id' | 'projectId' | 'provider'>[]
  openSession: ((id: string) => void) | null
  blockedByBatch: boolean
}) {
  const { t, i18n } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  // AgentPanel already owns this collection subscription; this is the same cached store.
  const projectStore = client.collection(projectsTopic)
  const scope = useMemo(() => ({}), [client, connection, project.id, projectStore, location])
  const [lease, setLease] = useState<Lease>(() => ({ scope }))
  const live = useRef<Lease | null>(null)
  const pending = useRef<{ lease: Lease; element: HTMLElement } | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [docked, setDocked] = useState(false)
  const root = useRef<HTMLElement>(null)
  const titleId = useId()
  const renew = useCallback(() => {
    const next = { scope }
    live.current = next
    setLease(next)
    return next
  }, [scope])
  const reset = useCallback(() => {
    pending.current = null
    renew()
    setView(null)
  }, [renew])

  useLayoutEffect(() => {
    let attached = true
    reset()
    const offConnection = client.connection.subscribe((next) => {
      if (attached && next !== connection) reset()
    })
    const offProjects = projectStore.subscribe((next) => {
      if (attached && !registered(next, project.id)) reset()
    })
    const update = (outside: boolean) => {
      if (!attached) return
      if (outside) reset()
      setDocked(!outside)
    }
    const offDock = location?.onChange(update)
    update(location?.isPoppedOut() !== false)
    return () => {
      attached = false
      live.current = null
      pending.current = null
      offConnection()
      offProjects()
      offDock?.()
    }
  }, [client, connection, project.id, projectStore, location, reset])

  function currentScope(element: HTMLElement) {
    return (
      root.current === element &&
      element.ownerDocument === window.document &&
      live.current?.scope === scope &&
      connection.status === 'open' &&
      connection.session.scopes.includes('read') &&
      client.connection.getState() === connection &&
      location?.isPoppedOut() === false &&
      registered(projectStore.getState(), project.id)
    )
  }

  function canAct(source: HTMLButtonElement) {
    const element = root.current
    return (
      live.current === lease &&
      lease.scope === scope &&
      element?.isConnected === true &&
      source.isConnected &&
      element.contains(source) &&
      source.ownerDocument === window.document &&
      currentScope(element)
    )
  }

  async function load(source: HTMLButtonElement) {
    const element = root.current
    if (!element || !canAct(source) || pending.current) return
    const attempt = { lease: renew(), element }
    pending.current = attempt
    setView({ lease: attempt.lease, value: { kind: 'loading' } })
    function report(result: ReviewBatchHistory) {
      if (pending.current !== attempt || live.current !== attempt.lease) return
      if (!currentScope(attempt.element)) {
        reset()
        return
      }
      const checked = ReviewBatchHistory.safeParse(result)
      const value =
        checked.success &&
        (checked.data.kind !== 'ready' ||
          checked.data.items.every(
            (item) =>
              item.receipt.projectId === project.id && Number.isFinite(Date.parse(item.acceptedAt)),
          ))
          ? checked.data
          : unavailable()
      setView({ lease: renew(), value })
    }
    try {
      report(await client.rpc.call(listReviewBatches, { projectId: project.id }))
    } catch {
      report(unavailable())
    } finally {
      if (pending.current === attempt) pending.current = null
    }
  }

  const current =
    docked && live.current === lease && view?.lease === lease && lease.scope === scope
      ? view.value
      : null
  const time = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  return (
    <section
      ref={root}
      aria-labelledby={titleId}
      className="shrink-0 border-t border-border p-2 text-xs wrap-anywhere"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={titleId} className="font-semibold">
          {t('panel.reviewHistory.title')}
        </h2>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!docked || current?.kind === 'loading'}
          onClick={(event) => void load(event.currentTarget)}
        >
          {t(
            current?.kind === 'ready' ? 'panel.reviewHistory.refresh' : 'panel.reviewHistory.load',
          )}
        </Button>
      </div>
      <p className="mt-1 text-muted">
        {t('panel.reviewHistory.project')}: <span dir="auto">{project.name}</span>
      </p>
      <p className="text-muted">{t('panel.reviewHistory.hint')}</p>
      {!docked ? (
        <p className="text-muted">{t('panel.reviewHistory.dockedOnly')}</p>
      ) : (
        <div aria-live="polite" className="max-h-48 space-y-2 overflow-auto mt-1">
          {current?.kind === 'ready' ? (
            current.items.length === 0 ? (
              <p>{t('panel.reviewHistory.empty')}</p>
            ) : (
              <>
                {current.more && (
                  <p className="text-muted">
                    {t('panel.reviewHistory.more', { count: RECENT_REVIEW_BATCH_LIMIT })}
                  </p>
                )}
                <ol className="space-y-2" aria-label={t('panel.reviewHistory.title')}>
                  {current.items.map(({ receipt, acceptedAt, phases }) => (
                    <li
                      key={receipt.runId}
                      className="rounded-(--bk-radius) border border-border p-2"
                    >
                      <p className="font-medium">
                        {t('panel.reviewHistory.pair', { id: receipt.runId.slice(0, 8) })}
                      </p>
                      <p className="text-muted">
                        {t('panel.reviewHistory.accepted')}:{' '}
                        <time dateTime={acceptedAt}>{time.format(Date.parse(acceptedAt))}</time>
                      </p>
                      <ol className="mt-1 flex flex-wrap gap-1">
                        {([0, 1] as const).map((index) => {
                          const sessionId = receipt.sessionIds[index]
                          const available = sessions.some(
                            (row) =>
                              row.id === sessionId &&
                              row.projectId === project.id &&
                              row.provider === 'openai-review',
                          )
                          return (
                            <li
                              key={sessionId}
                              className="min-w-0 grow basis-36 space-y-1 border border-border rounded-(--bk-radius) p-1"
                            >
                              <p className="font-medium">
                                {t('panel.reviewBatch.task', { number: index + 1 })}
                              </p>
                              <p>{t(`panel.reviewBatch.phase.${phases[index]}`)}</p>
                              <p className="font-mono text-muted select-text">
                                {t('panel.activity.sessionId', { id: sessionId.slice(0, 8) })}
                              </p>
                              {available && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={!openSession || blockedByBatch}
                                  aria-label={t('panel.reviewHistory.open', {
                                    id: sessionId.slice(0, 8),
                                    number: index + 1,
                                  })}
                                  onClick={(event) => {
                                    if (!blockedByBatch && canAct(event.currentTarget))
                                      openSession?.(sessionId)
                                  }}
                                >
                                  {t('panel.reviewHistory.openButton')}
                                </Button>
                              )}
                            </li>
                          )
                        })}
                      </ol>
                    </li>
                  ))}
                </ol>
              </>
            )
          ) : (
            <p>
              {t(
                current?.kind === 'loading'
                  ? 'panel.reviewHistory.loading'
                  : current?.kind === 'unavailable'
                    ? 'panel.reviewHistory.unavailable'
                    : 'panel.reviewHistory.start',
              )}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
