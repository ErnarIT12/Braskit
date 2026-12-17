import { RpcCallError } from '@braskit/client-core'
import {
  agentSessionsTopic,
  createAgentSession,
  projectsTopic,
  sendAgentMessage,
} from '@braskit/contracts'
import { Badge, Button } from '@braskit/ui'
import { definePanel } from '@braskit/workbench'
import { ArrowUpIcon, TerminalIcon } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useStore } from 'zustand'
import { useConnection, useSession } from '../../providers.tsx'
import { Transcript } from './Transcript.tsx'

type FailureReason = 'uncertain' | 'unavailable' | 'busy' | 'failed' | 'folder' | 'missing'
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
    }
  }
  return 'panel.agent.failed'
}

function AgentPanel() {
  const { t } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const projects = useStore(client.collection(projectsTopic))
  const sessions = useStore(client.collection(agentSessionsTopic))
  const [projectId, setProjectId] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState<Failure | null>(null)
  const [pending, setPending] = useState(false)
  const sending = useRef(false)
  const project = projects.byId[projectId]
  const choices = sessions.ids
    .flatMap((id) => sessions.byId[id] ?? [])
    .filter((row) => row.projectId === projectId && row.provider === 'codex')
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
  const current = choices.find((row) => row.id === sessionId)
  const key = sessionId || projectId
  const draft = drafts[key] ?? ''
  const canWrite = connection.status === 'open' && connection.session.scopes.includes('write')
  const linked = projects.status === 'ready' && sessions.status === 'ready'
  const unavailable = projects.status === 'error' || sessions.status === 'error'
  const ready =
    canWrite &&
    linked &&
    project?.inspection.status === 'ok' &&
    project.inspection.isGitRepo &&
    (!sessionId || current?.status === 'idle')
  const disabled = !ready || pending || draft.trim().length === 0

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (disabled || sending.current) return
    sending.current = true
    setPending(true)
    setFailure(null)
    let target = sessionId
    try {
      if (!target) {
        const created = await client.dispatch(createAgentSession, { projectId, provider: 'codex' })
        target = created.sessionId
        setSessionId(target)
        // A failed send should keep the text in this session, not create another one.
        setDrafts(({ [key]: _old, ...rest }) => ({ ...rest, [target]: draft }))
      }
      await client.dispatch(sendAgentMessage, {
        sessionId: target,
        messageId: crypto.randomUUID(),
        mode: 'turn',
        text: draft.trim(),
      })
      setDrafts(({ [target]: _old, ...rest }) => rest)
    } catch (error) {
      setFailure(failureKey(error))
    } finally {
      sending.current = false
      setPending(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col text-sm" data-testid="panel-agent">
      <header className="flex flex-wrap items-center gap-2 border-b border-border p-3">
        <TerminalIcon className="size-4 text-accent" aria-hidden="true" />
        <span className="font-mono font-medium">{t('panel.agent.provider')}</span>
        <select
          aria-label={t('panel.agent.project')}
          className="min-w-0 flex-1 rounded-(--bk-radius) border border-border bg-surface p-1"
          value={project ? projectId : ''}
          disabled={pending || projects.status !== 'ready'}
          onChange={(event) => {
            setProjectId(event.target.value)
            setSessionId('')
            setFailure(null)
          }}
        >
          <option value="">{t('panel.agent.project')}</option>
          {projects.ids.map((id) => {
            const row = projects.byId[id]
            return row ? (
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
            value={sessionId}
            disabled={pending || !linked}
            onChange={(event) => {
              setSessionId(event.target.value)
              setFailure(null)
            }}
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
      {project && current ? (
        <Transcript key={sessionId} sessionId={sessionId} />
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
            t('panel.agent.unavailable')
          ) : connection.status !== 'open' ? (
            t(`connection.${connection.status}`)
          ) : !canWrite ? (
            t('panel.agent.readOnly')
          ) : !linked ? (
            t('panel.agent.loading')
          ) : pending ? (
            t('panel.agent.sending')
          ) : current ? (
            <Badge tone={current.status === 'error' ? 'error' : 'accent'}>
              {t(`panel.agent.state.${current.status}`)}
            </Badge>
          ) : null}
          {project && <span className="truncate font-mono">{project.path}</span>}
        </div>
        {project && !project.inspection.isGitRepo && (
          <p className="text-warn">{t('panel.agent.gitRequired')}</p>
        )}
        <p className="text-xs text-muted">{t('panel.agent.independent')}</p>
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
