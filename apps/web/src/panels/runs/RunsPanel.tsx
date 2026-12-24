import { getDraftCodingStatus, projectsTopic, type DraftCodingStatus } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { definePanel, type PanelHostApi } from '@braskit/workbench'
import { ActivityIcon } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useStore } from 'zustand'
import { registration } from '../../project-switch/authority.ts'
import { useConnection } from '../../providers.tsx'
import type { HandoffTicket } from '../../review-handoff/model.ts'
import { useHandoffScope } from '../../review-handoff/scope.ts'

const SNAPSHOT_MS = 10_000
const FOLLOW_MS = 120_000
const POLL_MS = 1_000
const MAX_READS = 120
const stages = ['begin', 'awaiting', 'propose'] as const
type View = { kind: 'loading' | 'expired' | 'followStopped' | 'followExpired' } | DraftCodingStatus
type Clock = { wall: number; mono: number }
type Follow = Clock & { ticket: HandoffTicket; reads: number }
type Request = Clock & { ticket: HandoffTicket; follow: Follow | null }
type Timer = ReturnType<typeof setTimeout>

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

function now(): Clock {
  return { wall: Date.now(), mono: performance.now() }
}

function remaining(clock: Clock, limit = SNAPSHOT_MS) {
  const wall = Date.now() - clock.wall
  const mono = performance.now() - clock.mono
  return !Number.isFinite(wall) || !Number.isFinite(mono) || wall < 0 || mono < 0
    ? 0
    : limit - Math.max(wall, mono)
}

// A read cannot be revoked on the wire. Keep its occupancy (not its result) until the actual
// promise settles, even if the user stops following or closes and reopens the singleton panel.
function createReadGate() {
  let pending: object | null = null
  const listeners = new Set<() => void>()
  function notify() {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {
        // Observer failure cannot strand or release the physical read lease.
      }
    }
  }
  return {
    busy: () => pending !== null,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    claim(request: object) {
      if (pending) return false
      pending = request
      notify()
      return true
    },
    release(request: object) {
      if (pending !== request) return
      pending = null
      notify()
    },
  }
}
const gates = new WeakMap<object, ReturnType<typeof createReadGate>>()
function readGate(client: object) {
  let gate = gates.get(client)
  if (!gate) {
    gate = createReadGate()
    gates.set(client, gate)
  }
  return gate
}

/** A snapshot of the actual server's own current run, not a task queue or agent inventory. */
function Runs({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const root = useRef<HTMLElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const followButton = useRef<HTMLButtonElement>(null)
  const { handoff, authority, client, projectId } = useHandoffScope(api.windowLocation, root)
  const connection = useConnection()
  const rows = useStore(client.collection(projectsTopic))
  const gate = readGate(client)
  const busy = useSyncExternalStore(gate.subscribe, gate.busy, gate.busy)
  const active = useRef<Request | null>(null)
  const held = useRef<Request | null>(null)
  const following = useRef<Follow | null>(null)
  const timers = useRef<Partial<Record<'read' | 'snapshot' | 'poll' | 'follow', Timer>>>({})
  const [view, setView] = useState<View | null>(null)
  const [follow, setFollow] = useState<Follow | null>(null)
  const [generation, setGeneration] = useState(0)
  const liveGeneration = useRef(generation)
  const [gesture, setGesture] = useState(0)
  const liveGesture = useRef(gesture)
  const project = projectId ? registration(rows, projectId) : null
  const ready =
    !!handoff &&
    typeof project === 'object' &&
    project !== null &&
    project.inspection.status === 'ok' &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    connection.session.scopes.includes('write') &&
    api.windowLocation?.isPoppedOut() === false &&
    api.panelVisibility?.isVisible() !== false

  const rotateGesture = useCallback(() => {
    setGesture(++liveGesture.current)
  }, [])
  const retire = useCallback(() => {
    active.current = null
    held.current = null
    following.current = null
    for (const timer of Object.values(timers.current)) clearTimeout(timer)
    timers.current = {}
  }, [])
  const reset = useCallback(
    (next: View | null) => {
      retire()
      rotateGesture()
      setFollow(null)
      setView(next)
    },
    [retire, rotateGesture],
  )
  const clear = useCallback(() => {
    setGeneration(++liveGeneration.current)
    reset(null)
  }, [reset])

  useLayoutEffect(() => {
    clear()
    const offAuthority = authority.subscribe(clear)
    const offProject = handoff?.subscribe(() => {
      if (!handoff.matches(projectId, client)) clear()
    })
    const offVisibility = api.panelVisibility?.onChange(clear)
    window.document.addEventListener('visibilitychange', clear)
    window.addEventListener('blur', clear)
    window.addEventListener('focus', clear)
    window.addEventListener('pagehide', clear)
    window.addEventListener('pageshow', clear)
    return () => {
      liveGeneration.current++
      liveGesture.current++
      offAuthority()
      offProject?.()
      offVisibility?.()
      window.document.removeEventListener('visibilitychange', clear)
      window.removeEventListener('blur', clear)
      window.removeEventListener('focus', clear)
      window.removeEventListener('pagehide', clear)
      window.removeEventListener('pageshow', clear)
      retire()
    }
  }, [authority, client, projectId, handoff, api.panelVisibility, clear, retire])

  function scopePermits(ticket: HandoffTicket, requireVisibility: boolean) {
    const element = root.current
    const link = client.connection.getState()
    const dockVisible = api.panelVisibility?.isVisible()
    return (
      authority.permits(ticket) &&
      handoff?.matches(projectId, client) === true &&
      link === ticket.connection &&
      link.status === 'open' &&
      link.session.scopes.includes('write') &&
      (requireVisibility ? dockVisible === true : dockVisible !== false) &&
      !!element &&
      visible(element)
    )
  }

  function current(request: Request) {
    return (
      active.current === request &&
      following.current === request.follow &&
      scopePermits(request.ticket, request.follow !== null)
    )
  }

  function expireFollow(grant: Follow) {
    if (following.current === grant) reset({ kind: 'followExpired' })
  }

  function nextPoll(grant: Follow, snapshot: Request) {
    if (following.current !== grant || held.current !== snapshot) return
    if (grant.reads >= MAX_READS || remaining(grant, FOLLOW_MS) <= 0) {
      expireFollow(grant)
      return
    }
    timers.current.poll = setTimeout(() => {
      if (following.current !== grant || held.current !== snapshot) return
      delete timers.current.poll
      if (remaining(grant, FOLLOW_MS) <= 0) expireFollow(grant)
      else if (remaining(snapshot) <= 0) reset({ kind: 'expired' })
      else if (!scopePermits(grant.ticket, true)) {
        if (following.current === grant) clear()
      } else void read(grant.ticket, grant)
    }, POLL_MS)
  }

  async function read(ticket: HandoffTicket, grant: Follow | null) {
    if (
      !projectId ||
      gate.busy() ||
      active.current ||
      following.current !== grant ||
      !scopePermits(ticket, grant !== null)
    ) {
      if (grant && following.current === grant) reset({ kind: 'unavailable' })
      return
    }
    if (grant && (grant.reads >= MAX_READS || remaining(grant, FOLLOW_MS) <= 0)) {
      expireFollow(grant)
      return
    }
    const request: Request = { ...now(), ticket, follow: grant }
    active.current = request
    if (!held.current) setView({ kind: 'loading' })
    if (grant) grant.reads++
    const occupancy = {}
    if (!gate.claim(occupancy)) {
      reset({ kind: 'unavailable' })
      return
    }
    let completed = false
    try {
      // Acquiring the per-client gate notifies subscribers. Recheck the original scope and grant
      // after that notification, immediately before the single non-replayable local read.
      if (!current(request)) {
        if (active.current === request) clear()
        return
      }
      const budget = grant ? remaining(grant, FOLLOW_MS) : SNAPSHOT_MS
      if (budget <= 0) {
        if (grant) expireFollow(grant)
        else reset({ kind: 'expired' })
        return
      }
      const freshness = remaining(request)
      if (freshness <= 0) {
        reset({ kind: 'expired' })
        return
      }
      timers.current.read = setTimeout(
        () => {
          if (active.current !== request) return
          if (grant && remaining(grant, FOLLOW_MS) <= 0) expireFollow(grant)
          else reset({ kind: 'expired' })
        },
        Math.min(budget, freshness),
      )
      const value = await client.rpc.call(getDraftCodingStatus, { projectId })
      if (!current(request)) {
        if (active.current === request) clear()
        return
      }
      if (grant && remaining(grant, FOLLOW_MS) <= 0) {
        expireFollow(grant)
        return
      }
      const duration = remaining(request)
      if (duration <= 0) {
        reset({ kind: 'expired' })
        return
      }
      const parsed = getDraftCodingStatus.result.safeParse(value)
      if (!parsed.success || parsed.data.kind === 'unavailable') {
        reset({ kind: 'unavailable' })
        return
      }
      if (timers.current.snapshot !== undefined) clearTimeout(timers.current.snapshot)
      held.current = request
      setView(parsed.data)
      completed = true
      timers.current.snapshot = setTimeout(() => {
        if (held.current === request) reset({ kind: 'expired' })
      }, duration)
    } catch {
      if (current(request)) reset({ kind: 'unavailable' })
      else if (active.current === request) clear()
    } finally {
      if (active.current === request) {
        active.current = null
        if (timers.current.read !== undefined) clearTimeout(timers.current.read)
        delete timers.current.read
      }
      gate.release(occupancy)
      if (grant && completed) nextPoll(grant, request)
    }
  }

  function capture(
    source: HTMLButtonElement,
    expected: HTMLButtonElement | null,
    requireVisibility: boolean,
  ) {
    if (
      !ready ||
      generation !== liveGeneration.current ||
      gesture !== liveGesture.current ||
      gate.busy() ||
      following.current !== null ||
      source !== expected ||
      !visible(source) ||
      !root.current?.contains(source)
    )
      return null
    const ticket = authority.capture()
    return ticket && ticket.connection === connection && scopePermits(ticket, requireVisibility)
      ? ticket
      : null
  }

  function refresh(source: HTMLButtonElement) {
    const ticket = capture(source, button.current, false)
    if (!ticket) return
    reset(null)
    void read(ticket, null)
  }

  function startFollow(source: HTMLButtonElement) {
    const ticket = capture(source, followButton.current, true)
    if (!ticket) return
    reset(null)
    const grant: Follow = { ...now(), ticket, reads: 0 }
    following.current = grant
    setFollow(grant)
    timers.current.follow = setTimeout(() => expireFollow(grant), FOLLOW_MS)
    void read(ticket, grant)
  }

  function stopFollow(source: HTMLButtonElement) {
    if (
      follow &&
      following.current === follow &&
      generation === liveGeneration.current &&
      gesture === liveGesture.current &&
      source === followButton.current &&
      source.isConnected &&
      root.current?.contains(source)
    )
      reset({ kind: 'followStopped' })
  }

  const checked = held.current
  const displayed = !ready
    ? null
    : follow && remaining(follow, FOLLOW_MS) <= 0
      ? ({ kind: 'followExpired' } as const)
      : checked && remaining(checked) <= 0
        ? ({ kind: 'expired' } as const)
        : view
  const phase = displayed?.kind === 'active' ? displayed.phase : null
  const status = !ready
    ? 'scopeUnavailable'
    : displayed?.kind === 'active'
      ? displayed.phase
      : (displayed?.kind ?? 'initial')
  const statusText =
    status === 'followStopped' || status === 'followExpired'
      ? t(`panel.runs.${status}`)
      : t(`panel.runs.status.${status}`)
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
          {statusText}
        </p>
        <Button
          key={generation}
          ref={button}
          type="button"
          size="sm"
          variant="secondary"
          className="h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere"
          disabled={!ready || !!follow || busy}
          onClick={(event) => refresh(event.currentTarget)}
        >
          {t('panel.runs.refresh')}
        </Button>
        <Button
          key={`follow:${generation}:${gesture}`}
          ref={followButton}
          type="button"
          size="sm"
          variant="secondary"
          className="h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere"
          disabled={!follow && (!ready || busy || api.panelVisibility?.isVisible() !== true)}
          onClick={(event) =>
            follow ? stopFollow(event.currentTarget) : startFollow(event.currentTarget)
          }
        >
          {t(follow ? 'panel.runs.stopFollowing' : 'panel.runs.follow')}
        </Button>
        <p className="text-xs text-muted">{t('panel.runs.followDisclosure')}</p>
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
