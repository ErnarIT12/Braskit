import { getDraftCodingStatus, projectsTopic, type DraftCodingStatus } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { definePanel, type PanelHostApi } from '@braskit/workbench'
import { ActivityIcon } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useStore } from 'zustand'
import { registration } from '../../project-switch/authority.ts'
import { useConnection } from '../../providers.tsx'
import type { HandoffTicket } from '../../review-handoff/model.ts'
import { useHandoffScope } from '../../review-handoff/scope.ts'

const SNAPSHOT_MS = 10_000
const stages = ['begin', 'awaiting', 'propose'] as const
type View = { kind: 'loading' | 'expired' } | DraftCodingStatus
type Request = { ticket: HandoffTicket; wall: number; mono: number; pending: boolean }

function visible(root: HTMLElement): boolean {
  if (!root.isConnected || root.ownerDocument !== window.document || root.closest('[hidden]'))
    return false
  if (window.document.visibilityState === 'hidden') return false
  if (typeof root.checkVisibility === 'function')
    return root.checkVisibility({ visibilityProperty: true })
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    )
      return false
  }
  return true
}

function remaining(request: Request) {
  const wall = Date.now() - request.wall
  const mono = performance.now() - request.mono
  return !Number.isFinite(wall) || !Number.isFinite(mono) || wall < 0 || mono < 0
    ? 0
    : SNAPSHOT_MS - Math.max(wall, mono)
}

/** A snapshot of the actual server's own current run, not a task queue or agent inventory. */
function Runs({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const root = useRef<HTMLElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const { handoff, authority, client, projectId } = useHandoffScope(api.windowLocation, root)
  const connection = useConnection()
  const rows = useStore(client.collection(projectsTopic))
  const held = useRef<Request | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [generation, setGeneration] = useState(0)
  const liveGeneration = useRef(generation)
  const project = projectId ? registration(rows, projectId) : null
  const ready =
    !!handoff &&
    typeof project === 'object' &&
    project !== null &&
    project.inspection.status === 'ok' &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    connection.session.scopes.includes('write') &&
    api.windowLocation?.isPoppedOut() === false

  const resetSnapshot = useCallback(() => {
    held.current = null
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
    setView(null)
  }, [])
  const clear = useCallback(() => {
    liveGeneration.current++
    setGeneration(liveGeneration.current)
    resetSnapshot()
  }, [resetSnapshot])

  useLayoutEffect(() => {
    clear()
    const offAuthority = authority.subscribe(clear)
    const offProject = handoff?.subscribe(() => {
      if (!handoff.matches(projectId, client)) clear()
    })
    window.document.addEventListener('visibilitychange', clear)
    window.addEventListener('focus', clear)
    window.addEventListener('pageshow', clear)
    return () => {
      liveGeneration.current++
      offAuthority()
      offProject?.()
      window.document.removeEventListener('visibilitychange', clear)
      window.removeEventListener('focus', clear)
      window.removeEventListener('pageshow', clear)
      held.current = null
      if (timer.current !== null) clearTimeout(timer.current)
      timer.current = null
    }
  }, [authority, client, projectId, handoff, clear])

  function current(request: Request) {
    return (
      held.current === request &&
      authority.permits(request.ticket) &&
      handoff?.matches(projectId, client) === true &&
      client.connection.getState() === request.ticket.connection &&
      !!root.current &&
      visible(root.current)
    )
  }

  async function refresh(source: HTMLButtonElement) {
    if (
      !ready ||
      generation !== liveGeneration.current ||
      !projectId ||
      button.current !== source ||
      !visible(source) ||
      !root.current?.contains(source) ||
      held.current?.pending === true
    )
      return
    // Capture before any asynchronous operation; a registration/connection ABA retires it.
    const ticket = authority.capture()
    if (!ticket || ticket.connection !== connection) return
    const request: Request = { ticket, wall: Date.now(), mono: performance.now(), pending: true }
    resetSnapshot()
    held.current = request
    setView({ kind: 'loading' })
    if (!current(request)) {
      clear()
      return
    }
    try {
      const value = await client.rpc.call(getDraftCodingStatus, { projectId })
      if (!current(request)) {
        if (held.current === request) clear()
        return
      }
      const parsed = getDraftCodingStatus.result.safeParse(value)
      if (!parsed.success) {
        held.current = null
        setView({ kind: 'unavailable' })
        return
      }
      const duration = remaining(request)
      if (duration <= 0) {
        held.current = null
        setView({ kind: 'expired' })
        return
      }
      request.pending = false
      setView(parsed.data)
      timer.current = setTimeout(() => {
        if (held.current !== request) return
        held.current = null
        timer.current = null
        setView({ kind: 'expired' })
      }, duration)
    } catch {
      if (current(request)) {
        held.current = null
        setView({ kind: 'unavailable' })
      } else if (held.current === request) clear()
    }
  }

  const checked = held.current
  const displayed = !ready
    ? null
    : checked && !checked.pending && remaining(checked) <= 0
      ? ({ kind: 'expired' } as const)
      : view
  const phase = displayed?.kind === 'active' ? displayed.phase : null
  const status = !ready
    ? 'scopeUnavailable'
    : displayed?.kind === 'active'
      ? displayed.phase
      : (displayed?.kind ?? 'initial')
  return (
    <section
      ref={root}
      aria-label={t('panel.runs.title')}
      data-testid="panel-runs"
      className="flex h-full min-w-0 flex-col gap-(--bk-space-4) overflow-auto p-(--bk-space-4)"
    >
      <header className="grid min-w-0 gap-1">
        <h2 className="text-base font-semibold">{t('panel.runs.title')}</h2>
        {ready && typeof project === 'object' && project && (
          <p className="text-sm text-muted wrap-anywhere" dir="auto">
            {project.name}
          </p>
        )}
        <p className="text-sm text-muted">{t('panel.runs.scope')}</p>
      </header>
      <div className="grid min-w-0 gap-3 rounded-(--bk-radius) border border-border bg-surface p-3">
        <h3 className="flex items-center gap-2 font-semibold">
          <ActivityIcon aria-hidden="true" className="size-4 shrink-0 text-accent" />
          {t('panel.runs.coding')}
        </h3>
        <ol className="grid min-w-0 gap-2 border-l border-border pl-3">
          {stages.map((stage) => (
            <li
              key={stage}
              aria-current={phase === stage ? 'step' : undefined}
              className={
                phase === stage
                  ? 'font-semibold text-accent wrap-anywhere'
                  : 'text-sm text-muted wrap-anywhere'
              }
            >
              {t(`panel.runs.stage.${stage}`)}
            </li>
          ))}
        </ol>
        <p role="status" aria-label={t('panel.runs.statusLabel')} className="text-sm wrap-anywhere">
          {t(`panel.runs.status.${status}`)}
        </p>
        <Button
          key={generation}
          ref={button}
          type="button"
          size="sm"
          variant="secondary"
          className="h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere"
          disabled={!ready || displayed?.kind === 'loading'}
          onClick={(event) => void refresh(event.currentTarget)}
        >
          {t('panel.runs.refresh')}
        </Button>
        <p className="text-xs text-muted">{t('panel.runs.snapshot')}</p>
      </div>
      <p className="text-sm text-muted">{t('panel.runs.disclosure')}</p>
    </section>
  )
}

export const runsPanel = definePanel({
  type: 'runs',
  title: (t) => t('panel.runs.title'),
  icon: ActivityIcon,
  component: Runs,
  params: z.strictObject({}),
  defaultPlacement: 'right',
})
