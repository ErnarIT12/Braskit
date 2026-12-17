import { agentTranscriptTopic, type AgentItem } from '@braskit/contracts'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../providers.tsx'

function Entry({ item }: { item: AgentItem }) {
  const { t } = useTranslation()
  switch (item.kind) {
    case 'user_message':
    case 'assistant_text':
      return (
        <div className="grid gap-1 border-l-2 border-border px-3">
          <span className="font-mono text-xs text-accent">
            {item.kind === 'user_message' ? t('panel.agent.you') : t('panel.agent.provider')}
          </span>
          <p className="wrap-anywhere whitespace-pre-wrap">{item.text}</p>
        </div>
      )
    case 'notice':
      return <p className="wrap-anywhere text-muted">{item.message}</p>
    case 'tool_call':
      return <p className="wrap-anywhere font-mono text-xs">{item.title ?? item.name}</p>
    case 'turn_end':
      if (item.outcome === 'failed') {
        // Translate known, sanitized errors. Never render raw CLI failures.
        const reason = item.error?.message
        return (
          <p role="alert" className="text-error">
            {t('panel.agent.outcome.failed')}:{' '}
            {reason === 'Project folder is unavailable.'
              ? t('panel.agent.folder')
              : reason === 'Agent failed. Check the CLI and sign-in.'
                ? t('panel.agent.cli')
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

export function Transcript({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation()
  const { rpc } = useSession()
  const [entries, setEntries] = useState<AgentItem[]>([])
  const [partial, setPartial] = useState(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  useEffect(() => {
    // Subscriptions belong to this panel. The session's global collection cache is
    // keyed only by topic name, so it cannot distinguish two transcripts.
    const rows = new Map<string, AgentItem>()
    function publish() {
      setEntries([...rows.values()].sort((a, b) => a.seq - b.seq))
      setStatus('ready')
    }
    return rpc.subscribe(
      agentTranscriptTopic,
      { sessionId },
      {
        snapshot({ items, hasMore }) {
          rows.clear()
          for (const item of items) if (item.sessionId === sessionId) rows.set(item.id, item)
          setPartial(hasMore)
          publish()
        },
        delta({ upsert, remove }) {
          for (const item of upsert) if (item.sessionId === sessionId) rows.set(item.id, item)
          for (const id of remove) rows.delete(id)
          publish()
        },
        end() {
          setStatus('error')
        },
      },
    )
  }, [rpc, sessionId])

  useEffect(() => {
    if (pinned.current && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [entries])

  return (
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
      {entries.map((item) => (
        <Entry item={item} key={item.id} />
      ))}
      {status === 'error' && <p role="alert">{t('panel.agent.historyFailed')}</p>}
    </div>
  )
}
