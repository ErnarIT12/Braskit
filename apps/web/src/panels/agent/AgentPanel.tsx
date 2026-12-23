import { RpcCallError } from '@braskit/client-core'
import {
  agentSessionsTopic,
  createAgentSession,
  projectsTopic,
  retryAgentTurn,
  sendAgentMessage,
  type AgentItem,
} from '@braskit/contracts'
import { Badge, Button } from '@braskit/ui'
import { definePanel, type PanelHostApi } from '@braskit/workbench'
import { ArrowUpIcon, TerminalIcon } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useStore } from 'zustand'
import {
  useConnection,
  useReviewConfiguration,
  useSession,
  useWorkbenchProject,
} from '../../providers.tsx'
import { useDraftHold } from '../../project-switch/context.ts'
import { ReviewActivity } from './ReviewActivity.tsx'
import { ReviewBatch } from './ReviewBatch.tsx'
import {
  canOpenReviewSession,
  summarizeReviewProjects,
  type ReviewSessionFilter,
} from './review-activity.ts'
import { Transcript } from './Transcript.tsx'

type FailureReason =
  | 'uncertain'
  | 'unavailable'
  | 'busy'
  | 'failed'
  | 'folder'
  | 'missing'
  | 'notRetryable'
type Failure = `panel.agent.${FailureReason}`

function failureKey(error: unknown): Failure {
  if (error instanceof RpcCallError) {
    const { data, code } = error
    if (code === 'timeout') return 'panel.agent.uncertain'
    if (code === 'unknown_method') return 'panel.agent.unavailable'
    if (code === 'rejected' && data && typeof data === 'object' && 'reason' in data) {
      if (data.reason === 'provider_unknown') return 'panel.agent.unavailable'
      if (data.reason === 'project_not_found') return 'panel.agent.folder'
      if (data.reason === 'session_not_found') return 'panel.agent.missing'
      if (data.reason === 'session_busy') return 'panel.agent.busy'
      if (data.reason === 'turn_not_retryable') return 'panel.agent.notRetryable'
    }
  }
  return 'panel.agent.failed'
}
function AgentPanel({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const review = useReviewConfiguration()
  const projectStore = client.collection(projectsTopic)
  const projects = useStore(projectStore)
  const sessionStore = client.collection(agentSessionsTopic)
  const sessions = useStore(sessionStore)
  const workbenchProject = useWorkbenchProject()
  const [selectedProjectId, setProjectId] = useState('')
  const projectId = workbenchProject ?? selectedProjectId
  const [sessionId, setSessionId] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [failures, setFailures] = useState<{
    project: symbol
    bySession: ReadonlyMap<string, Failure>
  } | null>(null)
  const [batchEditing, setBatchEditing] = useState(false)
  const [pending, setPending] = useState(false)
  const [activityExpanded, setActivityExpanded] = useState(false)
  const [overviewOwner, setOverviewOwner] = useState<object | null>(null)
  const [activityFilter, setActivityFilter] = useState<{
    filter: ReviewSessionFilter
    projectId: string
    connection: typeof connection
  } | null>(null)
  const [retrying, setRetrying] = useState<string | null>(null)
  const [retried, setRetried] = useState<Record<string, string>>({})
  const sessionPicker = useRef<HTMLSelectElement>(null)
  useDraftHold(pending || Object.values(drafts).some((text) => text.length !== 0), drafts, pending)
  const sending = useRef(false)
  const panelRoot = useRef<HTMLDivElement>(null)
  const projectAuthority = useMemo(() => Symbol(), [client, projectId])
  const failure =
    failures?.project === projectAuthority ? failures.bySession.get(sessionId) : undefined
  const activeProject = useRef<symbol | null>(null)
  useLayoutEffect(() => {
    activeProject.current = projectAuthority
    return () => {
      activeProject.current = null
    }
  }, [projectAuthority])
  const disclosureId = useId()
  const project = projects.byId[projectId]
  const choices = sessions.ids
    .flatMap((id) => sessions.byId[id] ?? [])
    .filter((row) => row.projectId === projectId && row.provider === 'openai-review')
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
  const current = choices.find((row) => row.id === sessionId)
  const key = sessionId || projectId
  const draft = drafts[key] ?? ''
  const canRead = connection.status === 'open' && connection.session.scopes.includes('read')
  const canWrite = connection.status === 'open' && connection.session.scopes.includes('write')
  const batchConfigured = canWrite && review === 'configured' && project?.inspection.status === 'ok'
  const linked = projects.status === 'ready' && sessions.status === 'ready'
  const unavailable = projects.status === 'error' || sessions.status === 'error'
  const canViewOverview =
    workbenchProject === null &&
    linked &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read')
  const overviewAuthority = useMemo(() => ({}), [canViewOverview, client, connection, projectId])
  const overviewActive = activityExpanded && canViewOverview && overviewOwner === overviewAuthority
  const projectOverview = useMemo(
    () =>
      overviewActive
        ? summarizeReviewProjects(
            projects.ids.flatMap((id) => projects.byId[id] ?? []),
            sessions.ids.flatMap((id) => sessions.byId[id] ?? []),
          )
        : null,
    [overviewActive, projects.byId, projects.ids, sessions.byId, sessions.ids],
  )
  const ready =
    canWrite &&
    review === 'configured' &&
    linked &&
    project?.inspection.status === 'ok' &&
    (!sessionId || current?.status === 'idle')
  const disabled = !ready || pending || draft.trim().length === 0
  const canRetry =
    canWrite &&
    review === 'configured' &&
    linked &&
    project?.inspection.status === 'ok' &&
    current?.status === 'idle' &&
    !current.activeTurnId &&
    !current.stopPending &&
    current.requested.permissionMode === 'read-only' &&
    current.requested.model === null &&
    current.requested.effort === null &&
    current.queue.count === 0

  function actionOwner() {
    const root = panelRoot.current
    const mounted = () => root !== null && panelRoot.current === root
    const scoped = () => mounted() && activeProject.current === projectAuthority
    const onConnection = () => scoped() && client.connection.getState() === connection
    const canDispatch = () => {
      if (!onConnection()) return false
      const latest = projectStore.getState()
      return latest.status === 'ready' && latest.byId[projectId]?.inspection.status === 'ok'
    }
    return { mounted, scoped, onConnection, canDispatch }
  }

  // A response belongs to the session that issued it, not whichever transcript is visible.
  function recordFailure(target: string, next: Failure | null) {
    setFailures((old) => {
      const existing = old?.project === projectAuthority ? old.bySession : undefined
      if ((existing?.get(target) ?? null) === next) return old
      const bySession = new Map(existing)
      if (next) bySession.set(target, next)
      else bySession.delete(target)
      return bySession.size ? { project: projectAuthority, bySession } : null
    })
  }

  function chooseSession(target: string) {
    // Ordinary errors are transient. An unknown send outcome must still be visible on return.
    if (failure && failure !== 'panel.agent.uncertain') recordFailure(sessionId, null)
    setSessionId(target)
  }

  async function retry(turnId: string) {
    const owner = actionOwner()
    if (
      !canRetry ||
      pending ||
      sending.current ||
      retried[sessionId] === turnId ||
      !owner.canDispatch()
    )
      return
    sending.current = true
    setPending(true)
    setRetrying(turnId)
    setRetried((old) => ({ ...old, [sessionId]: turnId }))
    recordFailure(sessionId, null)
    try {
      await client.dispatch(retryAgentTurn, { sessionId, turnId })
    } catch (error) {
      if (!owner.scoped()) return
      // If the reply was lost, do not make a second paid attempt from the same row.
      const refused =
        error instanceof RpcCallError &&
        ['rejected', 'unknown_method', 'forbidden', 'bad_request'].includes(error.code)
      if (refused) {
        setRetried(({ [sessionId]: _turn, ...rest }) => rest)
      }
      recordFailure(sessionId, refused ? failureKey(error) : 'panel.agent.uncertain')
    } finally {
      if (owner.mounted()) {
        sending.current = false
        setRetrying(null)
        setPending(false)
      }
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const owner = actionOwner()
    if (disabled || sending.current || !owner.canDispatch()) return
    sending.current = true
    setPending(true)
    recordFailure(sessionId, null)
    let target = sessionId
    let issued = false
    try {
      if (!target) {
        const created = await client.dispatch(createAgentSession, {
          projectId,
          provider: 'openai-review',
        })
        // Do not move the draft to a stale session or send after changing workbench.
        if (!owner.canDispatch()) return
        target = created.sessionId
        setSessionId(target)
        // A failed send should keep the text in this session, not create another one.
        setDrafts(({ [key]: _old, ...rest }) => ({ ...rest, [target]: draft }))
      }
      if (!owner.canDispatch()) return
      issued = true
      await client.dispatch(sendAgentMessage, {
        sessionId: target,
        messageId: crypto.randomUUID(),
        mode: 'turn',
        text: draft.trim(),
      })
      // A definitive acknowledgment may arrive after reconnecting. Reconcile only this draft.
      if (owner.scoped()) {
        setDrafts((current) => {
          if (current[target] !== draft) return current
          const { [target]: _old, ...rest } = current
          return rest
        })
      }
    } catch (error) {
      if (owner.onConnection()) recordFailure(target, failureKey(error))
      else if (issued && owner.scoped()) recordFailure(target, 'panel.agent.uncertain')
    } finally {
      if (owner.mounted()) {
        sending.current = false
        setPending(false)
      }
    }
  }

  function openActivitySession(id: string) {
    if (
      sending.current ||
      pending ||
      batchEditing ||
      !canRead ||
      !actionOwner().onConnection() ||
      !canOpenReviewSession(projectStore.getState(), sessionStore.getState(), projectId, id)
    )
      return
    chooseSession(id)
    // The activity moves into the selected transcript; keep keyboard focus in its stable header.
    sessionPicker.current?.focus()
  }

  function showActivity(events: readonly AgentItem[] | null) {
    return (
      <ReviewActivity
        projectId={project ? projectId : null}
        currentProject={project ?? null}
        connected={connection.status === 'open'}
        status={
          unavailable ||
          projects.status === 'stale' ||
          sessions.status === 'stale' ||
          (connection.status === 'open' && !connection.session.scopes.includes('read'))
            ? 'unavailable'
            : linked
              ? 'ready'
              : 'loading'
        }
        rows={choices}
        sessionId={current?.id ?? null}
        events={events}
        projectOverview={
          canViewOverview
            ? {
                summary: projectOverview,
                onToggle: () => {
                  if (
                    client.connection.getState() !== connection ||
                    projectStore.getState().status !== 'ready' ||
                    sessionStore.getState().status !== 'ready'
                  )
                    return
                  setOverviewOwner((old) => (old === overviewAuthority ? null : overviewAuthority))
                },
              }
            : undefined
        }
        batch={
          project && !overviewActive ? (
            <ReviewBatch
              key={project.id}
              projectId={project.id}
              location={api.windowLocation}
              onEditingChange={setBatchEditing}
              canRead={linked && canRead}
              canStart={linked && batchConfigured}
              maySendNow={() => actionOwner().canDispatch()}
              sessions={choices}
              openSession={(id) => {
                const selected = choices.some((session) => session.id === id)
                if (!selected || !actionOwner().onConnection()) return
                chooseSession(id)
              }}
            />
          ) : undefined
        }
        openSession={linked && canRead && !pending ? openActivitySession : null}
        blockedByBatch={batchEditing}
        expanded={activityExpanded}
        filter={
          activityFilter?.projectId === projectId && activityFilter.connection === connection
            ? activityFilter.filter
            : 'all'
        }
        onFilter={(filter) => setActivityFilter({ filter, projectId, connection })}
        onToggle={() => {
          setOverviewOwner(null)
          setActivityFilter(null)
          setActivityExpanded((open) => !open)
        }}
      />
    )
  }

  return (
    <div ref={panelRoot} className="flex h-full min-h-0 flex-col text-sm" data-testid="panel-agent">
      <header className="flex flex-wrap items-center gap-2 border-b border-border p-3">
        <TerminalIcon className="size-4 text-accent" aria-hidden="true" />
        <span className="font-mono font-medium">{t('panel.agent.provider')}</span>
        <select
          aria-label={t('panel.agent.project')}
          className="min-w-0 flex-1 rounded-(--bk-radius) border border-border bg-surface p-1"
          value={project ? projectId : ''}
          disabled={workbenchProject !== null || pending || projects.status !== 'ready'}
          onChange={(event) => {
            setProjectId(event.target.value)
            setActivityFilter(null)
            setSessionId('')
            setFailures(null)
          }}
        >
          <option value="">{t('panel.agent.project')}</option>
          {projects.ids.map((id) => {
            const row = projects.byId[id]
            return row && (workbenchProject === null || id === workbenchProject) ? (
              <option key={id} value={id} disabled={row.inspection.status !== 'ok'}>
                {row.name} · {row.path}
              </option>
            ) : null
          })}
        </select>
        {project && (
          <select
            className="min-w-0 flex-1 rounded-(--bk-radius) border border-border bg-surface p-1"
            aria-label={t('panel.agent.session')}
            ref={sessionPicker}
            value={sessionId}
            disabled={pending || !linked}
            onChange={(event) => chooseSession(event.target.value)}
          >
            <option value="">{t('panel.agent.new')}</option>
            {choices.map((row) => (
              <option key={row.id} value={row.id}>
                {row.title || row.preview || row.id.slice(0, 8)}
              </option>
            ))}
          </select>
        )}
      </header>
      {!(project && current) && showActivity(null)}
      {project && current ? (
        <Transcript
          key={sessionId}
          sessionId={sessionId}
          activeTurnId={current.activeTurnId}
          retry={retry}
          retryEnabled={canRetry && !pending}
          retrying={retrying}
          retryLocked={retried[sessionId]}
          renderActivity={showActivity}
        />
      ) : (
        <div className="grid flex-1 place-content-center gap-2 overflow-auto p-5 text-muted">
          <p className="font-medium text-fg">{t('panel.agent.title')}</p>
          <p>
            {projects.status === 'ready' && projects.ids.length === 0
              ? t('panel.agent.noProjects')
              : !project
                ? t('panel.agent.project')
                : sessionId
                  ? t('panel.agent.missing')
                  : t('panel.agent.empty')}
          </p>
        </div>
      )}
      <form
        className="flex flex-col gap-2 border-t border-border bg-surface p-3"
        onSubmit={(event) => void submit(event)}
      >
        <div className="flex items-center gap-2 text-xs text-muted" role="status">
          {unavailable ? (
            t('panel.agent.collectionsUnavailable')
          ) : connection.status !== 'open' ? (
            t(`connection.${connection.status}`)
          ) : !canWrite ? (
            t('panel.agent.readOnly')
          ) : !linked ? (
            t('panel.agent.loading')
          ) : pending ? (
            t('panel.agent.sending')
          ) : review !== 'configured' ? (
            t(`panel.settings.connections.state.${review}`)
          ) : current ? (
            <Badge tone={current.status === 'error' ? 'error' : 'accent'}>
              {t(`panel.agent.state.${current.status}`)}
            </Badge>
          ) : null}
          {project && <span className="truncate font-mono">{project.path}</span>}
        </div>
        <p id={disclosureId} className="text-xs text-muted">
          {t('panel.agent.independent')}
        </p>
        {failure && (
          <p role="alert" className="text-error">
            {t(failure)}
          </p>
        )}
        {current?.lastError && (
          <p role="alert" className="text-error">
            {t('panel.agent.retry')}
          </p>
        )}
        <div className="flex items-end gap-2">
          <textarea
            rows={3}
            maxLength={100000}
            className="min-w-0 flex-1 resize-y rounded-(--bk-radius) border border-border bg-bg p-2 focus:border-accent"
            aria-label={t('panel.agent.task')}
            aria-describedby={disclosureId}
            placeholder={t('panel.agent.task')}
            value={draft}
            disabled={!project || pending}
            onChange={(event) => {
              const text = event.target.value
              setDrafts((old) => ({ ...old, [key]: text }))
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }
            }}
          />
          <Button type="submit" disabled={disabled} aria-label={t('panel.agent.send')} size="icon">
            <ArrowUpIcon aria-hidden="true" />
          </Button>
        </div>
      </form>
    </div>
  )
}

export const agentPanel = definePanel({
  type: 'agent',
  title: (t) => t('panel.agent.title'),
  icon: TerminalIcon,
  component: AgentPanel,
  params: z.object({}),
})
