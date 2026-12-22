import {
  getReviewTokenUsage,
  type AgentSession,
  type Project,
  type ReviewUsageScope,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession } from '../../providers.tsx'

type Lease = { wallStart: number; monotonicStart: number; validForMs: number }
type View = { epoch: object } & (
  | { kind: 'loading' | 'unavailable' }
  | { kind: 'reported'; inputTokens: number; outputTokens: number; lease: Lease }
)

function remaining(lease: Lease, now: number): number {
  const wallElapsed = Date.now() - lease.wallStart
  const monoElapsed = now - lease.monotonicStart
  if (wallElapsed < 0 || monoElapsed < 0) return 0
  return lease.validForMs - Math.max(wallElapsed, monoElapsed)
}

/** Explicitly queries one durable review while its expanded activity detail is visible. */
export function ReviewUsage({
  scope,
  authority,
  project,
}: {
  scope: ReviewUsageScope
  authority: AgentSession
  project: Project
}) {
  const { t, i18n } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const root = useRef<HTMLDivElement>(null)
  // A stop can evict the cache and leave the final row idle with the same terminal sequence.
  // Treat a fresh session/project row as a new view without retaining its contents.
  const epoch = useMemo(() => ({}), [connection, authority, project])
  const activeEpoch = useRef(epoch)
  activeEpoch.current = epoch
  const pending = useRef<{ epoch: object } | null>(null)
  const [view, setView] = useState<View | null>(null)
  const current = view?.epoch === epoch ? view : null

  useEffect(() => {
    if (activeEpoch.current !== epoch) return
    if (pending.current && pending.current.epoch !== epoch) pending.current = null
    if (view && view.epoch !== epoch) {
      // The render guard already hides this view. Release its counters as well.
      setView((latest) => (latest === view ? null : latest))
      return
    }
    const owner = root.current?.ownerDocument.defaultView
    if (!owner || view?.kind !== 'reported') return
    const { lease, epoch: origin } = view
    let timer: number | undefined
    function check() {
      if (!owner) return
      owner.clearTimeout(timer)
      const time = remaining(lease, owner.performance.now())
      if (time <= 0) {
        setView((latest) => (latest === view ? { kind: 'unavailable', epoch: origin } : latest))
      } else timer = owner.setTimeout(check, time)
    }
    check()
    owner.addEventListener('focus', check)
    return () => {
      owner.clearTimeout(timer)
      owner.removeEventListener('focus', check)
    }
  }, [epoch, view])

  async function show(): Promise<void> {
    const element = root.current
    const owner = element?.ownerDocument.defaultView
    if (
      !element ||
      !owner ||
      connection.status !== 'open' ||
      !connection.session.scopes.includes('read') ||
      connection !== client.connection.getState() ||
      pending.current?.epoch === epoch
    )
      return
    const call = { epoch }
    pending.current = call
    const isCurrent = () =>
      pending.current === call &&
      activeEpoch.current === epoch &&
      root.current === element &&
      connection === client.connection.getState()
    const wallStart = Date.now()
    const monotonicStart = owner.performance.now()
    setView({ kind: 'loading', epoch })
    try {
      const result = await client.rpc.call(getReviewTokenUsage, scope)
      if (!isCurrent()) return
      if (result.kind === 'reported') {
        const lease = { wallStart, monotonicStart, validForMs: result.validForMs }
        if (remaining(lease, owner.performance.now()) > 0) {
          setView({
            kind: 'reported',
            epoch,
            lease,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
          })
          return
        }
      }
      setView({ kind: 'unavailable', epoch })
    } catch {
      if (isCurrent()) setView({ kind: 'unavailable', epoch })
    } finally {
      if (pending.current === call) pending.current = null
    }
  }

  if (connection.status !== 'open' || !connection.session.scopes.includes('read')) return null
  const displayLease = root.current?.ownerDocument.defaultView?.performance
  const reported =
    current?.kind === 'reported' && displayLease && remaining(current.lease, displayLease.now()) > 0
      ? current
      : null
  const format = new Intl.NumberFormat(i18n.resolvedLanguage)
  return (
    <div ref={root} className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
        aria-disabled={current?.kind === 'loading'}
        onClick={() => void show()}
      >
        {t('panel.activity.tokenUsage.show')}
      </Button>
      <p role="status" className="min-w-0 tabular-nums text-muted wrap-anywhere">
        {reported
          ? t('panel.activity.tokenUsage.reported', {
              input: format.format(reported.inputTokens),
              output: format.format(reported.outputTokens),
            })
          : current?.kind === 'loading'
            ? t('panel.activity.tokenUsage.loading')
            : current
              ? t('panel.activity.tokenUsage.unavailable')
              : ''}
      </p>
    </div>
  )
}
