import {
  getDraftCodingStatus,
  getParallelDraftCodingStatus,
  projectsTopic,
} from '@braskit/contracts'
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
import { RunsModePicker, RunsStatusView, type RunMode, type RunsView } from './RunsStatusView.tsx'

const SNAPSHOT_MS = 10_000
const FOLLOW_MS = 120_000
const POLL_MS = 1_000
const MAX_READS = 120
type Clock = { wall: number; mono: number }
type Follow = Clock & { ticket: HandoffTicket; mode: RunMode; reads: number }
type Request = Clock & { ticket: HandoffTicket; mode: RunMode; follow: Follow | null }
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
  const modePicker = useRef<HTMLSelectElement>(null)
  const [mode, setMode] = useState<RunMode>('single')
  const liveMode = useRef<RunMode>('single')
  const { handoff, authority, client, projectId } = useHandoffScope(api.windowLocation, root)
  const connection = useConnection()
  const rows = useStore(client.collection(projectsTopic))
  const gate = readGate(client)
  const busy = useSyncExternalStore(gate.subscribe, gate.busy, gate.busy)
  const active = useRef<Request | null>(null)
  const held = useRef<Request | null>(null)
  const following = useRef<Follow | null>(null)
  const timers = useRef<Partial<Record<'read' | 'snapshot' | 'poll' | 'follow', Timer>>>({})
  const [view, setView] = useState<RunsView | null>(null)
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
    (next: RunsView | null) => {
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

  function modePermits(expected: RunMode) {
    const picker = modePicker.current
    return (
      liveMode.current === expected &&
      picker?.value === expected &&
      picker.isConnected &&
      picker.ownerDocument === window.document &&
      root.current?.contains(picker) === true
    )
  }

  function current(request: Request) {
    return (
      active.current === request &&
      modePermits(request.mode) &&
      following.current === request.follow &&
      scopePermits(request.ticket, request.follow !== null)
    )
  }

  function expireFollow(grant: Follow) {
    if (following.current === grant) reset({ kind: 'followExpired' })
  }

  function nextPoll(grant: Follow, snapshot: Request) {
    if (following.current !== grant || held.current !== snapshot) return
    if (!modePermits(grant.mode)) {
      clear()
      return
    }
    if (grant.reads >= MAX_READS || remaining(grant, FOLLOW_MS) <= 0) {
      expireFollow(grant)
      return
    }
    timers.current.poll = setTimeout(() => {
      if (following.current !== grant || held.current !== snapshot) return
      delete timers.current.poll
      if (!modePermits(grant.mode)) {
        clear()
        return
      }
      if (remaining(grant, FOLLOW_MS) <= 0) expireFollow(grant)
      else if (remaining(snapshot) <= 0) reset({ kind: 'expired' })
      else if (!scopePermits(grant.ticket, true)) {
        if (following.current === grant) clear()
      } else void read(grant.ticket, grant, grant.mode)
    }, POLL_MS)
  }

  async function read(ticket: HandoffTicket, grant: Follow | null, requestedMode: RunMode) {
    if (
      !projectId ||
      !modePermits(requestedMode) ||
      (grant !== null && grant.mode !== requestedMode) ||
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
    const request: Request = { ...now(), ticket, mode: requestedMode, follow: grant }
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
      const value =
        request.mode === 'single'
          ? await client.rpc.call(getDraftCodingStatus, { projectId })
          : await client.rpc.call(getParallelDraftCodingStatus, { projectId })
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
      const parsed =
        request.mode === 'single'
          ? getDraftCodingStatus.result.safeParse(value)
          : getParallelDraftCodingStatus.result.safeParse(value)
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
      !modePermits(mode) ||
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
    void read(ticket, null, mode)
  }

  function startFollow(source: HTMLButtonElement) {
    const ticket = capture(source, followButton.current, true)
    if (!ticket) return
    reset(null)
    const grant: Follow = { ...now(), ticket, mode, reads: 0 }
    following.current = grant
    setFollow(grant)
    timers.current.follow = setTimeout(() => expireFollow(grant), FOLLOW_MS)
    void read(ticket, grant, mode)
  }

  function stopFollow(source: HTMLButtonElement) {
    if (
      follow &&
      following.current === follow &&
      modePermits(follow.mode) &&
      generation === liveGeneration.current &&
      gesture === liveGesture.current &&
      source === followButton.current &&
      source.isConnected &&
      root.current?.contains(source)
    )
      reset({ kind: 'followStopped' })
  }

  const checked = held.current
  const displayed =
    !ready || mode !== liveMode.current || (checked !== null && checked.mode !== mode)
      ? null
      : follow && remaining(follow, FOLLOW_MS) <= 0
        ? ({ kind: 'followExpired' } as const)
        : checked && remaining(checked) <= 0
          ? ({ kind: 'expired' } as const)
          : view
  function changeMode(source: HTMLSelectElement) {
    if (
      source !== modePicker.current ||
      !visible(source) ||
      !root.current?.contains(source) ||
      generation !== liveGeneration.current ||
      mode !== liveMode.current
    )
      return
    const next = source.value
    if ((next !== 'single' && next !== 'parallel') || next === liveMode.current) return
    // Retire continuously, even before React commits this selection. The physical
    // gate is still held by any unresolved old-mode read until its promise settles.
    liveMode.current = next
    clear()
    setMode(next)
  }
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
        <RunsModePicker mode={mode} picker={modePicker} changeMode={changeMode} />
        <h3 className="flex items-center gap-2 font-semibold">
          <ActivityIcon aria-hidden="true" className="size-4 shrink-0 text-accent" />
          {t(mode === 'single' ? 'panel.runs.coding' : 'panel.runs.parallel.title')}
        </h3>
        <RunsStatusView mode={mode} ready={ready} displayed={displayed} />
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
      <p className="text-sm text-muted">
        {t(mode === 'single' ? 'panel.runs.disclosure' : 'panel.runs.parallel.disclosure')}
      </p>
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
