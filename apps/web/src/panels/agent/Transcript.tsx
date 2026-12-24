import {
  agentLiveTopic,
  agentTranscriptTopic,
  applyAgentLivePatch,
  isRetryableReviewFailure,
  type AgentItem,
  type AgentLiveSnapshot,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession } from '../../providers.tsx'
import type { PanelWindowLocation } from '@braskit/workbench'
import { ReviewComparison } from './ReviewComparison.tsx'
import { ReplyReplacement } from './ReplyReplacement.tsx'
import { createReplyProof, validReplyRows } from './reply-replacement-proof.ts'

function Entry({
  item,
  compare = false,
  replacement,
}: {
  item: AgentItem
  compare?: boolean
  replacement?: ReactNode
}) {
  const { t } = useTranslation()
  switch (item.kind) {
    case 'user_message':
    case 'assistant_text':
      return (
        <div
          className="grid gap-1 border-l-2 border-border px-3"
          data-turn-id={item.turnId ?? undefined}
          data-retry-of={item.kind === 'user_message' ? item.retryOfTurnId : undefined}
        >
          <span className="font-mono text-xs text-accent">
            {item.kind === 'assistant_text'
              ? t('panel.agent.provider')
              : item.retryOfTurnId
                ? t('panel.agent.retryAttempt')
                : t('panel.agent.you')}
          </span>
          <p className="wrap-anywhere whitespace-pre-wrap">{item.text}</p>
          {compare && item.kind === 'assistant_text' && <ReviewComparison reply={item.text} />}
          {replacement}
        </div>
      )
    case 'notice':
      return <p className="wrap-anywhere text-muted">{item.message}</p>
    case 'tool_call':
      return <p className="wrap-anywhere font-mono text-xs">{item.title ?? item.name}</p>
    case 'turn_end':
      if (item.outcome === 'failed') {
        // Translate known, sanitized errors. Never render raw provider failures.
        const reason = item.error?.message
        return (
          <p role="alert" className="text-error">
            {t('panel.agent.outcome.failed')}:{' '}
            {reason === 'Project folder is unavailable.'
              ? t('panel.agent.folder')
              : t('panel.agent.retry')}
          </p>
        )
      }
      return <p className="text-xs text-muted">{t(`panel.agent.outcome.${item.outcome}`)}</p>
    case 'request':
      return item.status === 'pending' ? <p>{t('panel.agent.state.awaiting_human')}</p> : null
    case 'thinking':
      return null
  }
}

export function Transcript({
  sessionId,
  activeTurnId,
  retry,
  retryEnabled,
  retrying,
  retryLocked,
  renderActivity,
  replacementLocation,
  replacementPermits,
}: {
  sessionId: string
  activeTurnId: string | null
  retry(turnId: string): Promise<void>
  retryEnabled: boolean
  retrying: string | null
  retryLocked: string | undefined
  renderActivity?(events: readonly AgentItem[] | null): ReactNode
  replacementLocation?: PanelWindowLocation | undefined
  replacementPermits?(): boolean
}) {
  const { t } = useTranslation()
  const { rpc, connection: connectionStore } = useSession()
  const connection = useConnection()
  const [preview, setPreview] = useState<{
    connection: typeof connection
    sessionId: string
    snapshot: AgentLiveSnapshot
  } | null>(null)
  const [activityReady, setActivityReady] = useState<{
    connection: typeof connection
    sessionId: string
  } | null>(null)
  const [entries, setEntries] = useState<AgentItem[]>([])
  const [replyProof] = useState(createReplyProof)
  const proven = useSyncExternalStore(replyProof.subscribe, replyProof.get)
  const [partial, setPartial] = useState(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const latest = entries.findLast((item) => item.kind === 'turn_end')
  const retryTurn = isRetryableReviewFailure(latest) ? latest?.turnId : null
  const completed = new Set(
    entries.flatMap((item) =>
      item.kind === 'turn_end' && item.outcome === 'success' ? [item.turnId] : [],
    ),
  )

  useEffect(() => {
    // Subscriptions belong to this panel. The session's global collection cache is
    // keyed only by topic name, so it cannot distinguish two transcripts.
    const rows = new Map<string, AgentItem>()
    const link = connectionStore.getState()
    let alive = true
    let fresh = false
    let linkRetired = false
    const retireProof = () => {
      fresh = false
      replyProof.clear()
    }
    const offConnection = connectionStore.subscribe(() => {
      // An old subscription cannot regain replacement authority after a connection ABA.
      linkRetired = true
      retireProof()
    })
    function confirmActivity() {
      // Other collections can finish resubscribing before this transcript.
      // Only acknowledge data on the connection this subscription has confirmed.
      const observed = connectionStore.getState()
      if (observed.status === 'open') setActivityReady({ connection: observed, sessionId })
    }
    function publish() {
      if (!alive) return
      confirmActivity()
      const items = [...rows.values()].sort((a, b) => a.seq - b.seq)
      if (
        fresh &&
        !linkRetired &&
        link.status === 'open' &&
        connectionStore.getState() === link &&
        validReplyRows(items, sessionId)
      )
        replyProof.publish({ connection: link, sessionId, rows: items })
      else retireProof()
      setEntries(items)
      setStatus('ready')
    }
    const unsubscribe = rpc.subscribe(
      agentTranscriptTopic,
      { sessionId },
      {
        snapshot({ items, hasMore }) {
          if (!alive) return
          retireProof()
          fresh =
            !linkRetired &&
            link.status === 'open' &&
            connectionStore.getState() === link &&
            validReplyRows(items, sessionId)
          rows.clear()
          for (const item of items) if (item.sessionId === sessionId) rows.set(item.id, item)
          setPartial(hasMore)
          publish()
        },
        delta({ upsert, remove }) {
          if (!alive) return
          if (
            !validReplyRows(upsert, sessionId) ||
            new Set(remove).size !== remove.length ||
            upsert.some((row) => remove.includes(row.id))
          )
            retireProof()
          for (const item of upsert) if (item.sessionId === sessionId) rows.set(item.id, item)
          for (const id of remove) rows.delete(id)
          publish()
        },
        resumed() {
          if (!alive) return
          linkRetired = true
          retireProof()
          confirmActivity()
        },
        end() {
          if (!alive) return
          linkRetired = true
          retireProof()
          setStatus('error')
          setActivityReady(null)
        },
      },
    )
    return () => {
      alive = false
      retireProof()
      offConnection()
      unsubscribe()
    }
  }, [connectionStore, rpc, sessionId, replyProof])

  useEffect(() => {
    if (connection.status !== 'open') return
    let active = true
    let snapshot: AgentLiveSnapshot = { turnId: null, blocks: [] }
    const publish = () => {
      if (active) setPreview({ connection, sessionId, snapshot })
    }
    const unsubscribe = rpc.subscribeLive(
      agentLiveTopic,
      { sessionId },
      {
        snapshot(value) {
          snapshot = value
          publish()
        },
        live(patch) {
          const previous =
            snapshot.turnId === patch.turnId ? snapshot : { turnId: null, blocks: [] }
          snapshot = applyAgentLivePatch(previous, patch)
          publish()
        },
        end() {
          snapshot = { turnId: null, blocks: [] }
          publish()
        },
      },
    )
    return () => {
      active = false
      unsubscribe()
    }
  }, [connection, rpc, sessionId])

  const live =
    status === 'ready' &&
    connection.status === 'open' &&
    preview?.connection === connection &&
    preview.sessionId === sessionId
      ? preview.snapshot
      : null
  const provisional =
    live?.turnId &&
    live.turnId === activeTurnId &&
    !entries.some((item) => item.kind === 'turn_end' && item.turnId === live.turnId)
      ? live.blocks.find(
          (block) =>
            block.kind === 'assistant_text' && !entries.some((item) => item.id === block.itemId),
        )
      : undefined

  useEffect(() => {
    if (pinned.current && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [entries, provisional])

  const transcript = (
    <div
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4"
      role="log"
      ref={log}
      aria-label={t('panel.agent.transcript')}
      onScroll={(event) => {
        const el = event.currentTarget
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
      }}
    >
      {status === 'loading' && <p>{t('panel.agent.loading')}</p>}
      {partial && <p className="text-xs text-muted">{t('panel.agent.recent')}</p>}
      {entries.map((item) => {
        if (item.id !== latest?.id || !retryTurn || status !== 'ready')
          return (
            <Entry
              item={item}
              key={item.id}
              replacement={
                proven &&
                proven.connection === connection &&
                proven.sessionId === sessionId &&
                item.kind === 'assistant_text' &&
                proven.rows.at(-2) === item &&
                replacementPermits ? (
                  <ReplyReplacement
                    proof={replyProof}
                    snapshot={proven}
                    location={replacementLocation}
                    selected={replacementPermits}
                  />
                ) : null
              }
              compare={
                item.kind === 'assistant_text' &&
                item.parentToolCallItemId === null &&
                item.turnId !== null &&
                completed.has(item.turnId)
              }
            />
          )
        return (
          <div key={item.id}>
            <Entry item={item} />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-2"
              disabled={!retryEnabled || retryLocked === retryTurn}
              title={t('panel.agent.retryDisclosure')}
              onClick={() => void retry(retryTurn)}
            >
              {t(retrying === retryTurn ? 'panel.agent.retrying' : 'panel.agent.retryAction')}
            </Button>
          </div>
        )
      })}
      {provisional && (
        <div
          className="grid gap-1 border-l-2 border-accent px-3"
          data-testid="agent-live-preview"
          aria-live="off"
        >
          <span className="font-mono text-xs text-accent">{t('panel.agent.streaming')}</span>
          <p className="wrap-anywhere whitespace-pre-wrap">{provisional.text}</p>
        </div>
      )}
      {status === 'error' && <p role="alert">{t('panel.agent.historyFailed')}</p>}
    </div>
  )

  const activityEntries =
    status === 'ready' &&
    connection.status === 'open' &&
    activityReady?.connection === connection &&
    activityReady.sessionId === sessionId
      ? entries
      : null
  return (
    <>
      {renderActivity?.(activityEntries)}
      {transcript}
    </>
  )
}
