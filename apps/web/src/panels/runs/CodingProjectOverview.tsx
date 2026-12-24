import type { CollectionState, ConnectionState } from '@braskit/client-core'
import {
  CODING_PROJECT_OVERVIEW_LIMIT,
  ProjectId,
  codingProjectOverviewMatchesRequest,
  getCodingProjectOverview,
  projectsTopic,
  type CodingProjectOverviewRow,
  type Project,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelHostApi } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { now, readGate, remaining, visible, type Clock } from './runs-read-gate.ts'
import type { RunsViewMode } from './RunsStatusView.tsx'
import { RunsWorkspaceSwitch } from './RunsWorkspaceSwitch.tsx'
import { ProjectCodingStatus } from './ProjectCodingStatus.tsx'

const PAGE_SIZE = CODING_PROJECT_OVERVIEW_LIMIT
const labels = 'panel.runs.overview' as const
const wrap = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'
type View =
  | { kind: 'loading' | 'unavailable' | 'expired' }
  | { kind: 'ready'; rows: CodingProjectOverviewRow[] }
type Request = Clock & {
  epoch: number
  page: number
  root: HTMLElement
  connection: ConnectionState
  rows: CollectionState<Project>
  projects: readonly Project[]
  ids: string[]
}

function registeredRows(rows: CollectionState<Project>) {
  if (rows.status !== 'ready') return []
  const checked = new Set<string>()
  return rows.ids.flatMap((id) => {
    if (checked.has(id) || !ProjectId.safeParse(id).success) return []
    checked.add(id)
    const row = rows.byId[id]
    return row?.id === id ? [row] : []
  })
}

// Two distinct project pairs may coexist. A solo run (including a draining one)
// remains globally exclusive with every pair and every other solo run.
function consistent(rows: readonly CodingProjectOverviewRow[]) {
  let solos = 0,
    pairs = 0
  for (const row of rows) {
    if (row.kind !== 'reported') continue
    if (row.single.kind === 'active' || row.single.kind === 'draining') solos++
    if (row.parallel.kind === 'active') pairs++
  }
  return solos <= 1 && pairs <= 2 && !(solos && pairs)
}

/** One explicit, bounded snapshot. No provider calls, no other project's draft or worker grant. */
export function CodingProjectOverview({
  api,
  permitsMode,
}: {
  api: PanelHostApi
  permitsMode(mode: RunsViewMode): boolean
}) {
  const { t } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const projectId = useWorkbenchProject()
  const context = useContext(ReviewHandoffContext)
  const handoff = context?.matches(projectId, client) ? context : null
  const route = useContext(ProjectSwitchContext)
  const cancelFrom = route?.cancelFrom
  const navPage = useRef(true),
    navWindow = useRef(true)
  const store = client.collection(projectsTopic)
  const rows = useStore(store)
  const gate = readGate(client)
  const busy = useSyncExternalStore(gate.subscribe, gate.busy, gate.busy)
  const root = useRef<HTMLElement>(null)
  const refresh = useRef<HTMLButtonElement>(null)
  const previous = useRef<HTMLButtonElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  const active = useRef<Request | null>(null)
  const held = useRef<Request | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [page, setPage] = useState(0)
  const livePage = useRef(page)
  const [epoch, setEpoch] = useState(0)
  const liveEpoch = useRef(epoch)
  const [view, setView] = useState<View | null>(null)
  const ready =
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    connection.session.scopes.includes('write') &&
    rows.status === 'ready' &&
    (projectId === null || handoff?.matches(projectId, client) === true) &&
    (!route ||
      (route.client === client && route.value === (projectId ?? '') && route.permitsScope())) &&
    api.windowLocation?.isPoppedOut() === false &&
    api.panelVisibility?.isVisible() === true
  const all = ready ? registeredRows(rows) : []
  const shown = all.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const retire = useCallback(() => {
    active.current = null
    held.current = null
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }, [])
  const reset = useCallback(
    (nextView: View | null) => {
      retire()
      setView(nextView)
    },
    [retire],
  )
  const clear = useCallback(() => {
    setEpoch(++liveEpoch.current)
    reset(null)
    if (root.current) cancelFrom?.(root.current)
  }, [reset, cancelFrom])

  useLayoutEffect(() => {
    const mountedRoot = root.current
    clear()
    function resetPage() {
      clear()
      livePage.current = 0
      setPage(0)
    }
    const offRows = store.subscribe(resetPage)
    const offLink = client.connection.subscribe(clear)
    const offProject = handoff?.subscribe(() => {
      if (!handoff.matches(projectId, client)) clear()
    })
    const offDock = api.windowLocation?.onChange(clear)
    const offVisibility = api.panelVisibility?.onChange(clear)
    const blur = () => {
      navWindow.current = false
      clear()
    }
    const focus = () => {
      navWindow.current = true
      clear()
    }
    const pageHide = () => {
      navPage.current = false
      clear()
    }
    const pageShow = () => {
      navPage.current = true
      clear()
    }
    window.document.addEventListener('visibilitychange', clear)
    window.addEventListener('blur', blur)
    window.addEventListener('focus', focus)
    window.addEventListener('pagehide', pageHide)
    window.addEventListener('pageshow', pageShow)
    return () => {
      liveEpoch.current++
      offRows()
      offLink()
      offProject?.()
      offDock?.()
      offVisibility?.()
      window.document.removeEventListener('visibilitychange', clear)
      window.removeEventListener('blur', blur)
      window.removeEventListener('focus', focus)
      window.removeEventListener('pagehide', pageHide)
      window.removeEventListener('pageshow', pageShow)
      retire()
      if (mountedRoot) cancelFrom?.(mountedRoot)
    }
  }, [
    store,
    client,
    projectId,
    handoff,
    api.windowLocation,
    api.panelVisibility,
    clear,
    retire,
    cancelFrom,
  ])

  function scopePermits(request: Request) {
    const current = client.connection.getState()
    return (
      current === request.connection &&
      current.status === 'open' &&
      current.session.scopes.includes('read') &&
      current.session.scopes.includes('write') &&
      (projectId === null || handoff?.matches(projectId, client) === true) &&
      (!route ||
        (route.client === client && route.value === (projectId ?? '') && route.permitsScope())) &&
      permitsMode('overview') &&
      api.windowLocation?.isPoppedOut() === false &&
      api.panelVisibility?.isVisible() === true &&
      root.current === request.root &&
      visible(request.root) &&
      liveEpoch.current === request.epoch &&
      livePage.current === request.page &&
      store.getState() === request.rows &&
      request.rows.status === 'ready' &&
      request.projects.every((project) => registration(store.getState(), project.id) === project)
    )
  }
  function current(request: Request) {
    return active.current === request && scopePermits(request)
  }
  function capture(source: HTMLButtonElement, expected: HTMLButtonElement | null): Request | null {
    const element = root.current
    if (
      !ready ||
      !element ||
      source !== expected ||
      !element.contains(source) ||
      !visible(source) ||
      epoch !== liveEpoch.current ||
      page !== livePage.current
    )
      return null
    const request: Request = {
      ...now(),
      epoch,
      page,
      root: element,
      connection,
      rows,
      projects: shown,
      ids: shown.map((project) => project.id),
    }
    return scopePermits(request) ? request : null
  }
  function openWorkspace(project: Project, source: HTMLButtonElement) {
    const location = api.windowLocation
    if (
      !route ||
      !route.available ||
      route.client !== client ||
      route.value !== (projectId ?? '') ||
      !location ||
      project.id === projectId ||
      source.disabled ||
      !shown.includes(project)
    )
      return
    try {
      const request = capture(source, source)
      const row = source.closest('[data-runs-project-id]')
      if (!request || !row || !request.projects.includes(project)) return
      const exact = () =>
        navPage.current &&
        navWindow.current &&
        root.current === request.root &&
        source.isConnected &&
        row.isConnected &&
        source.ownerDocument === window.document &&
        row.ownerDocument === window.document &&
        request.root.contains(row) &&
        row.contains(source) &&
        source.closest('[data-runs-project-id]') === row &&
        row.getAttribute('data-runs-project-id') === project.id &&
        liveEpoch.current === request.epoch &&
        livePage.current === request.page
      const permits = () => {
        try {
          return (
            exact() &&
            scopePermits(request) &&
            visible(source) &&
            registration(store.getState(), project.id) === project &&
            route.permitsScope() &&
            exact()
          )
        } catch {
          return false
        }
      }
      if (!permits() || source.disabled || !exact()) return
      route.requestRow(project, source, location, permits)
    } catch {
      /* Unavailable scope. Never select by another route. */
    }
  }
  function changePage(offset: -1 | 1, source: HTMLButtonElement) {
    if (!capture(source, offset < 0 ? previous.current : next.current)) return
    const target = page + offset
    if (target < 0 || target * PAGE_SIZE >= all.length) return
    clear()
    livePage.current = target
    setPage(target)
  }
  async function check(source: HTMLButtonElement) {
    if (gate.busy() || active.current) return
    const request = capture(source, refresh.current)
    if (!request || request.ids.length === 0) return
    const params = getCodingProjectOverview.params.safeParse({ projectIds: request.ids })
    if (!params.success) return
    reset({ kind: 'loading' })
    active.current = request
    const occupancy = {}
    if (!gate.claim(occupancy)) {
      reset({ kind: 'unavailable' })
      return
    }
    try {
      if (!current(request)) {
        if (active.current === request) clear()
        return
      }
      const budget = remaining(request)
      if (budget <= 0) {
        reset({ kind: 'expired' })
        return
      }
      timer.current = setTimeout(() => {
        if (active.current === request) reset({ kind: 'expired' })
      }, budget)
      const response = await client.rpc.call(getCodingProjectOverview, params.data)
      if (!current(request)) {
        if (active.current === request) clear()
        return
      }
      const parsed = getCodingProjectOverview.result.safeParse(response)
      if (
        !parsed.success ||
        !codingProjectOverviewMatchesRequest(params.data, parsed.data) ||
        !consistent(parsed.data.rows)
      ) {
        if (current(request)) reset({ kind: 'unavailable' })
        else if (active.current === request) clear()
        return
      }
      if (!current(request)) {
        if (active.current === request) clear()
        return
      }
      const duration = remaining(request)
      if (duration <= 0) {
        reset({ kind: 'expired' })
        return
      }
      if (timer.current !== null) clearTimeout(timer.current)
      active.current = null
      held.current = request
      setView({ kind: 'ready', rows: parsed.data.rows })
      timer.current = setTimeout(() => {
        if (held.current === request) reset({ kind: 'expired' })
      }, duration)
    } catch {
      if (current(request)) reset({ kind: 'unavailable' })
      else if (active.current === request) clear()
    } finally {
      if (active.current === request) active.current = null
      gate.release(occupancy)
    }
  }

  const snapshot = held.current
  const permitted = ready && epoch === liveEpoch.current && page === livePage.current
  const displayed = !permitted
    ? null
    : view?.kind === 'ready' && (!snapshot || !scopePermits(snapshot) || remaining(snapshot) <= 0)
      ? ({ kind: 'expired' } as const)
      : view
  const status = !permitted
    ? 'scopeUnavailable'
    : !shown.length
      ? 'empty'
      : (displayed?.kind ?? 'initial')
  return (
    <section ref={root} aria-label={t(`${labels}.title`)} className="grid min-w-0 gap-3">
      <h3 className="font-semibold">{t(`${labels}.title`)}</h3>
      <p className="text-sm text-muted">{t(`${labels}.disclosure`)}</p>
      {shown.length > 0 && route?.client === client && route.value === (projectId ?? '') && (
        <p className="text-sm text-muted">{t(`${labels}.switchDisclosure`)}</p>
      )}
      <p role="status" aria-label={t(`${labels}.statusLabel`)} className="text-sm wrap-anywhere">
        {t(`${labels}.status.${status}`)}
      </p>
      {shown.length > 0 && (
        <>
          <p className="text-sm text-muted">
            {t(`${labels}.range`, {
              start: page * PAGE_SIZE + 1,
              end: page * PAGE_SIZE + shown.length,
              total: all.length,
            })}
          </p>
          <ol className="grid min-w-0 gap-2" aria-label={t(`${labels}.projects`)}>
            {shown.map((project, index) => (
              <li
                key={project.id}
                data-runs-project-id={project.id}
                className="grid min-w-0 gap-1 rounded-(--bk-radius) border border-border p-2"
              >
                <h4 className="font-semibold wrap-anywhere" dir="auto">
                  {project.name}
                </h4>
                <ProjectCodingStatus
                  row={displayed?.kind === 'ready' ? displayed.rows[index] : undefined}
                />
                {route?.client === client && route.value === (projectId ?? '') && (
                  <RunsWorkspaceSwitch
                    key={`switch:${epoch}:${project.id}`}
                    current={project.id === projectId}
                    enabled={permitted && route.available && navPage.current && navWindow.current}
                    number={page * PAGE_SIZE + index + 1}
                    name={project.name}
                    open={(source) => openWorkspace(project, source)}
                  />
                )}
              </li>
            ))}
          </ol>
          {all.length > PAGE_SIZE && (
            <div className="flex flex-wrap gap-2">
              <Button
                key={`prev:${epoch}`}
                ref={previous}
                type="button"
                size="sm"
                variant="secondary"
                className={wrap}
                disabled={!permitted || page === 0}
                onClick={(event) => changePage(-1, event.currentTarget)}
              >
                {t(`${labels}.previous`)}
              </Button>
              <Button
                key={`next:${epoch}`}
                ref={next}
                type="button"
                size="sm"
                variant="secondary"
                className={wrap}
                disabled={!permitted || (page + 1) * PAGE_SIZE >= all.length}
                onClick={(event) => changePage(1, event.currentTarget)}
              >
                {t(`${labels}.next`)}
              </Button>
            </div>
          )}
        </>
      )}
      <Button
        key={epoch}
        ref={refresh}
        type="button"
        size="sm"
        variant="secondary"
        className={wrap}
        disabled={!permitted || !shown.length || busy}
        onClick={(event) => void check(event.currentTarget)}
      >
        {t(`${labels}.refresh`)}
      </Button>
    </section>
  )
}
