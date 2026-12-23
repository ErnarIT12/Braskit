import { RpcCallError, type ClientSession } from '@braskit/client-core'
import {
  getReviewBatch,
  getReviewBatchSupport,
  MAX_REVIEW_BATCH_TEXT,
  startReviewBatch,
  type AgentSession,
  type ReviewBatchLink,
  type ReviewBatchSnapshot,
  type ReviewBatchSupport,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useDraftHold } from '../../project-switch/context.ts'
import { useConnection, useReviewSending, useSession } from '../../providers.tsx'

// Remember only recent IDs for this application instance. Layout and disk do not receive them.
const remembered = new WeakMap<ClientSession, Map<string, string>>()
const MAX_REMEMBERED_PROJECTS = 8
const noTexts: [string, string] = ['', '']
const lanes = [0, 1] as const
const finished = (phase: string) =>
  phase === 'completed' || phase === 'failed' || phase === 'interrupted'

function remember(client: ClientSession, projectId: string, id: string | null) {
  let runs = remembered.get(client)
  if (!runs) {
    runs = new Map()
    remembered.set(client, runs)
  }
  runs.delete(projectId)
  if (id) runs.set(projectId, id)
  if (runs.size > MAX_REMEMBERED_PROJECTS) {
    const first = runs.keys().next().value
    if (first !== undefined) runs.delete(first)
  }
}

type Props = {
  projectId: string
  location: PanelWindowLocation | undefined
  canRead: boolean
  canStart: boolean
  maySendNow(): boolean
  sessions: readonly Pick<AgentSession, 'id' | 'status' | 'nextSeq' | 'activeTurnId'>[]
  openSession(sessionId: string): void
  onEditingChange?(editing: boolean): void
}

export function ReviewBatch(props: Props) {
  const { t } = useTranslation()
  const { location } = props
  const [open, setOpen] = useState(false)
  const [dockedBy, setDockedBy] = useState<PanelWindowLocation | undefined>()
  const content = useId()
  useLayoutEffect(() => {
    if (!location) {
      setOpen(false)
      setDockedBy(undefined)
      return
    }
    const update = (outside: boolean) => {
      // Do not keep a paid draft or its acknowledgment if both moves are batched.
      if (outside) setOpen(false)
      setDockedBy(outside ? undefined : location)
    }
    const dispose = location.onChange(update)
    update(location.isPoppedOut())
    return dispose
  }, [location])
  const available = dockedBy === location && location?.isPoppedOut() === false
  return (
    <section
      className="shrink-0 border-t border-border pt-2"
      aria-label={t('panel.reviewBatch.title')}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={!available}
        aria-expanded={available && open}
        aria-controls={available && open ? content : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {t('panel.reviewBatch.title')}
      </Button>
      {!available && <p className="p-2 text-muted">{t('panel.reviewBatch.dockedOnly')}</p>}
      {available && open && (
        <div id={content}>
          <BatchContent key={props.projectId} {...props} />
        </div>
      )}
    </section>
  )
}

function BatchContent({
  projectId,
  location,
  canRead,
  canStart,
  maySendNow,
  sessions,
  openSession,
  onEditingChange,
}: Props) {
  const { t } = useTranslation()
  const client = useSession()
  const { control, snapshot: sending } = useReviewSending()
  const connection = useConnection()
  const [tracked, setTracked] = useState<{
    client: ClientSession
    projectId: string
    id: string | null
  } | null>(null)
  const runId =
    tracked?.client === client && tracked.projectId === projectId
      ? tracked.id
      : (remembered.get(client)?.get(projectId) ?? null)
  const setRunId = (id: string | null) => setTracked({ client, projectId, id })
  const [texts, setTexts] = useState(noTexts)
  const [acknowledged, setAcknowledged] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [refused, setRefused] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [supported, setSupported] = useState<{
    client: ClientSession
    connection: typeof connection
    status: ReviewBatchSupport
  } | null>(null)
  const [known, setKnown] = useState<{ client: ClientSession; receipt: ReviewBatchLink } | null>(
    null,
  )
  const [read, setRead] = useState<{
    client: ClientSession
    connection: typeof connection
    runId: string
    snapshot: ReviewBatchSnapshot
  } | null>(null)
  const origin = useRef<object | null>(null)
  const pending = useRef(false)
  const current =
    connection.status === 'open' &&
    client.connection.getState() === connection &&
    location?.isPoppedOut() === false
  const support =
    supported?.client === client && supported.connection === connection ? supported.status : null
  const enabled = current && canRead && canStart && support === 'configured'

  useEffect(() => {
    if (!current || !canRead || !canStart || runId) return
    let stopped = false
    const save = (status: ReviewBatchSupport) => {
      if (!stopped && client.connection.getState() === connection) {
        setSupported({ client, connection, status })
      }
    }
    void client.rpc.call(getReviewBatchSupport, { projectId }).then(
      (result) => save(result.status),
      () => save('unavailable'),
    )
    return () => {
      stopped = true
    }
  }, [canRead, canStart, client, connection, current, projectId, runId])

  useLayoutEffect(() => {
    const owner = {}
    origin.current = owner
    pending.current = false
    setTexts(noTexts)
    setAcknowledged(false)
    setSubmitting(false)
    setRefused(false)
    return () => {
      origin.current = null
    }
  }, [client, connection, projectId])

  // Only expose a boolean. The texts and consent retain their original lifetime and scope.
  const editing = submitting || (!runId && (texts.some((text) => text.length > 0) || acknowledged))
  useDraftHold(editing, texts, acknowledged)
  // Report input events before React commits, then reconcile the actual editing state.
  useLayoutEffect(() => {
    onEditingChange?.(editing)
  })
  useLayoutEffect(() => () => onEditingChange?.(false), [onEditingChange])

  const snapshot =
    current &&
    canRead &&
    read?.client === client &&
    read.connection === connection &&
    read.runId === runId
      ? read.snapshot
      : null
  const found = snapshot?.kind === 'found' ? snapshot : null
  const revision = (
    known?.client === client && known.receipt.runId === runId ? known.receipt : null
  )?.sessionIds
    .map((sessionId) => {
      const session = sessions.find((row) => row.id === sessionId)
      return session ? [session.status, session.nextSeq, session.activeTurnId].join(':') : ''
    })
    .join('/')
  useEffect(() => {
    if (!runId || !canRead || !current || submitting) return
    let stopped = false
    const save = (result: ReviewBatchSnapshot) => {
      if (stopped || client.connection.getState() !== connection || location?.isPoppedOut()) return
      if (
        result.kind === 'found' &&
        (result.receipt.projectId !== projectId || result.receipt.runId !== runId)
      ) {
        return
      }
      if (result.kind === 'found') {
        setKnown((old) =>
          old?.client === client && old.receipt.runId === runId
            ? old
            : { client, receipt: result.receipt },
        )
      }
      setRead({ client, connection, runId, snapshot: result })
    }
    void client.rpc
      .call(getReviewBatch, { projectId, runId })
      .then(save, () => save({ kind: 'unknown' }))
    return () => {
      stopped = true
    }
  }, [
    canRead,
    client,
    connection,
    current,
    location,
    projectId,
    refresh,
    revision,
    runId,
    submitting,
  ])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const owner = origin.current
    if (
      !owner ||
      !enabled ||
      !control.permits(sending) ||
      !maySendNow() ||
      location?.isPoppedOut() !== false ||
      !event.currentTarget.isConnected ||
      event.currentTarget.ownerDocument.defaultView !== window ||
      pending.current ||
      runId ||
      !acknowledged ||
      texts.some((text) => !text.trim()) ||
      client.connection.getState() !== connection
    ) {
      return
    }
    const id = crypto.randomUUID()
    pending.current = true
    onEditingChange?.(true)
    setSubmitting(true)
    setRefused(false)
    remember(client, projectId, id)
    setRunId(id)
    try {
      await client.rpc.call(startReviewBatch, {
        runId: id,
        projectId,
        acknowledged: true,
        texts,
      })
      if (origin.current === owner) {
        setTexts(noTexts)
        setAcknowledged(false)
      }
    } catch (error) {
      if (origin.current !== owner) return
      // A lost acknowledgement is not a license to send a second pair.
      if (
        error instanceof RpcCallError &&
        ['bad_request', 'forbidden', 'rejected', 'unknown_method'].includes(error.code)
      ) {
        remember(client, projectId, null)
        setRunId(null)
        const data = error.data
        const reason = data && typeof data === 'object' && 'reason' in data ? data.reason : null
        if (reason === 'history_limit') {
          setSupported({ client, connection, status: 'history_limit' })
        } else {
          setRefused(true)
        }
      } else {
        setTexts(noTexts)
        setAcknowledged(false)
      }
    } finally {
      if (origin.current === owner) {
        pending.current = false
        setSubmitting(false)
      }
    }
  }

  if (!canRead || !current) {
    return <p className="px-2 py-1 text-muted">{t('panel.reviewBatch.unavailable')}</p>
  }

  if (runId) {
    return (
      <div className="max-h-48 space-y-2 overflow-auto p-2">
        <div aria-live="polite">
          {found ? (
            <ol className="space-y-1">
              {lanes.map((index) => {
                const sessionId = found.receipt.sessionIds[index]
                return (
                  <li key={sessionId} className="flex flex-wrap items-center gap-2">
                    <span>{t('panel.reviewBatch.task', { number: index + 1 })}</span>
                    <span>{t(`panel.reviewBatch.phase.${found.phases[index]}`)}</span>
                    {sessions.some((session) => session.id === sessionId) && (
                      <Button type="button" size="sm" onClick={() => openSession(sessionId)}>
                        {t('panel.reviewBatch.open', { number: index + 1 })}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ol>
          ) : (
            <p>{t(`panel.reviewBatch.${snapshot ? 'unknown' : 'checking'}`)}</p>
          )}
        </div>
        {!submitting && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setRefresh((n) => n + 1)}
          >
            {t('panel.reviewBatch.refresh')}
          </Button>
        )}
        {found?.phases.every(finished) && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              remember(client, projectId, null)
              setRunId(null)
              setRead(null)
            }}
          >
            {t('panel.reviewBatch.clear')}
          </Button>
        )}
      </div>
    )
  }

  return enabled ? (
    <form className="max-h-48 space-y-2 overflow-auto p-2" onSubmit={(event) => void submit(event)}>
      <p>{t('panel.reviewBatch.disclosure')}</p>
      {sending.paused && <p role="status">{t('panel.settings.connections.paused')}</p>}
      {lanes.map((index) => (
        <label key={index} className="grid gap-1">
          {t('panel.reviewBatch.task', { number: index + 1 })}
          <textarea
            rows={2}
            maxLength={MAX_REVIEW_BATCH_TEXT}
            className="min-w-0 rounded-(--bk-radius) border border-border bg-bg p-2"
            value={texts[index]}
            onChange={(event) => {
              const text = event.target.value
              onEditingChange?.(true)
              setTexts((previous) => (index === 0 ? [text, previous[1]] : [previous[0], text]))
            }}
          />
        </label>
      ))}
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(event) => {
            if (event.target.checked === acknowledged) return
            onEditingChange?.(true)
            setAcknowledged(event.target.checked)
          }}
        />
        {t('panel.reviewBatch.accept')}
      </label>
      {refused && <p role="alert">{t('panel.reviewBatch.refused')}</p>}
      <Button
        type="submit"
        size="sm"
        disabled={sending.paused || !acknowledged || texts.some((text) => !text.trim())}
      >
        {t('panel.reviewBatch.send')}
      </Button>
    </form>
  ) : (
    <p className="px-2 py-1 text-muted">
      {t(
        support === 'history_limit'
          ? 'panel.reviewBatch.historyLimit'
          : canStart && support === null
            ? 'panel.reviewBatch.checkingSupport'
            : 'panel.reviewBatch.unavailable',
      )}
    </p>
  )
}
