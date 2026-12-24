import {
  getDraftCodingAvailability,
  getParallelDraftCodingAvailability,
  getReviewBatchSupport,
  projectsTopic,
  ProjectId,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation, PanelVisibility } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { useBridge, useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { useReviewSendOrigin } from '../../review-send-origin.ts'
type Phase = 'unknown' | 'checking' | 'configured' | 'notConfigured' | 'unavailable'
type Batch =
  | 'unknown'
  | 'checking'
  | 'configured'
  | 'history_limit'
  | 'unavailable'
  | 'needsProject'
type Snapshot = { epoch: number; single: Phase; parallel: Phase; batch: Batch }
const labels = 'panel.settings.modeCapabilities' as const

function createGate() {
  let pending: object | null = null
  const listeners = new Set<() => void>()
  function notify() {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {}
    }
  }
  return {
    busy: () => pending !== null,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    claim(ticket: object) {
      if (pending) return false
      pending = ticket
      notify()
      return true
    },
    release(ticket: object) {
      if (pending !== ticket) return
      pending = null
      notify()
    },
  }
}
const gates = new WeakMap<object, ReturnType<typeof createGate>>()
function gateFor(client: object) {
  let gate = gates.get(client)
  if (!gate) {
    gate = createGate()
    gates.set(client, gate)
  }
  return gate
}

function domVisible(element: HTMLElement) {
  if (element.closest('[hidden]') || document.visibilityState !== 'visible') return false
  if (typeof element.checkVisibility === 'function')
    return element.checkVisibility({ visibilityProperty: true })
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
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

/** Local configuration snapshots only; never provider/account authentication or billing. */
export function DraftCodingConnection({
  location,
  visibility,
}: {
  location?: PanelWindowLocation | undefined
  visibility?: PanelVisibility | undefined
}) {
  const { t } = useTranslation(),
    client = useSession(),
    connection = useConnection(),
    projectId = useWorkbenchProject(),
    bridge = useBridge(),
    route = useContext(ProjectSwitchContext),
    origin = useReviewSendOrigin(location)
  const store = projectId ? client.collection(projectsTopic) : null
  const subscribe = useCallback(
    (listener: () => void) => store?.subscribe(listener) ?? (() => {}),
    [store],
  )
  const rows = useSyncExternalStore(
    subscribe,
    useCallback(() => store?.getState() ?? null, [store]),
  )
  const row = projectId && rows ? registration(rows, projectId) : null
  const project = typeof row === 'object' && row !== null ? row : null
  const canBatch =
    !!project &&
    ProjectId.safeParse(project.id).success &&
    project.inspection.status === 'ok' &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    connection.session.scopes.includes('write')
  const gate = gateFor(client),
    busy = useSyncExternalStore(gate.subscribe, gate.busy)
  const root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    active = useRef<object | null>(null),
    liveEpoch = useRef(0)
  const [epoch, setEpoch] = useState(0),
    [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [panelVisible, setPanelVisible] = useState(() => visibility?.isVisible() === true),
    [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible')
  const retire = useCallback(() => {
    active.current = null
    setEpoch(++liveEpoch.current)
    setSnapshot(null)
  }, [])
  useLayoutEffect(() => {
    retire()
    setPanelVisible(visibility?.isVisible() === true)
    setPageVisible(document.visibilityState === 'visible')
    const offLink = client.connection.subscribe(retire),
      offProjects = store?.subscribe(retire),
      offDock = location?.onChange(retire)
    const offVisible = visibility?.onChange((next) => {
      retire()
      setPanelVisible(next)
    })
    const page = (event: Event) => {
      retire()
      setPageVisible(event.type !== 'pagehide' && document.visibilityState === 'visible')
    }
    document.addEventListener('visibilitychange', page)
    window.addEventListener('pagehide', page)
    window.addEventListener('pageshow', page)
    return () => {
      active.current = null
      liveEpoch.current++
      offLink()
      offProjects?.()
      offDock?.()
      offVisible?.()
      document.removeEventListener('visibilitychange', page)
      window.removeEventListener('pagehide', page)
      window.removeEventListener('pageshow', page)
    }
  }, [client, connection, projectId, store, location, visibility, bridge, retire])
  const previousRoute = useRef(route)
  useLayoutEffect(() => {
    const prev = previousRoute.current
    previousRoute.current = route
    if (prev !== route && prev) {
      try {
        if (!route || !prev.permitsScope()) retire()
      } catch {
        retire()
      }
    }
  }, [route, retire])
  const routeMatches =
    route !== null
      ? route.client === client && route.value === (projectId ?? '')
      : !bridge && projectId === null
  const ready =
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    !origin.outside &&
    panelVisible &&
    pageVisible &&
    routeMatches &&
    (!route || route.available) &&
    (!projectId || !!project)
  function permits(expected: number, element: HTMLDivElement, source: HTMLButtonElement) {
    const exact = () =>
      liveEpoch.current === expected &&
      root.current === element &&
      trigger.current === source &&
      element.isConnected &&
      source.isConnected &&
      element.contains(source) &&
      element.ownerDocument === window.document &&
      source.ownerDocument === window.document
    try {
      return (
        exact() &&
        ready &&
        visibility?.isVisible() === true &&
        domVisible(element) &&
        origin.permits() &&
        client.connection.getState() === connection &&
        (!store || store.getState() === rows) &&
        routeMatches &&
        (!route || route.permitsScope()) &&
        exact()
      )
    } catch {
      return false
    }
  }
  async function check(source: HTMLButtonElement) {
    const element = root.current
    if (
      !element ||
      source.disabled ||
      active.current ||
      gate.busy() ||
      !permits(epoch, element, source) ||
      active.current ||
      source.disabled
    )
      return
    const ticket = {}
    active.current = ticket
    if (!gate.claim(ticket)) {
      if (active.current === ticket) active.current = null
      return
    }
    let revoked = false
    const current = () => {
      if (
        revoked ||
        active.current !== ticket ||
        !permits(epoch, element, source) ||
        active.current !== ticket
      ) {
        revoked = true
        return false
      }
      return true
    }
    const batchProject = canBatch ? project : null
    async function configured(
      method: typeof getDraftCodingAvailability | typeof getParallelDraftCodingAvailability,
    ): Promise<Phase> {
      try {
        if (!current()) return 'unavailable'
        const rpc = client.rpc
        const call = rpc.call
        if (!current()) return 'unavailable'
        const response: unknown = await Reflect.apply(call, rpc, [method, {}])
        const result = method.result.safeParse(response)
        return result.success
          ? result.data.configured
            ? 'configured'
            : 'notConfigured'
          : 'unavailable'
      } catch {
        return 'unavailable'
      }
    }
    async function batch(): Promise<Batch> {
      if (!batchProject) return 'needsProject'
      try {
        if (!current()) return 'unavailable'
        const rpc = client.rpc
        const call = rpc.call
        if (!current()) return 'unavailable'
        const response: unknown = await Reflect.apply(call, rpc, [
          getReviewBatchSupport,
          { projectId: batchProject.id },
        ])
        const result = getReviewBatchSupport.result.safeParse(response)
        return result.success ? result.data.status : 'unavailable'
      } catch {
        return 'unavailable'
      }
    }
    let published = false
    try {
      if (!current()) return
      setSnapshot({
        epoch,
        single: 'checking',
        parallel: 'checking',
        batch: batchProject ? 'checking' : 'needsProject',
      })
      const [single, parallel, reviewBatch] = await Promise.allSettled([
        configured(getDraftCodingAvailability),
        configured(getParallelDraftCodingAvailability),
        batch(),
      ])
      if (current()) {
        published = true
        setSnapshot({
          epoch,
          single: single.status === 'fulfilled' ? single.value : 'unavailable',
          parallel: parallel.status === 'fulfilled' ? parallel.value : 'unavailable',
          batch: reviewBatch.status === 'fulfilled' ? reviewBatch.value : 'unavailable',
        })
      }
    } finally {
      if (active.current === ticket) {
        active.current = null
        if (!published) setSnapshot((prev) => (prev?.epoch === epoch ? null : prev))
      }
      gate.release(ticket)
    }
  }
  const report = snapshot?.epoch === epoch ? snapshot : null
  const single = ready ? (report?.single ?? 'unknown') : 'unavailable',
    parallel = ready ? (report?.parallel ?? 'unknown') : 'unavailable'
  const support: Batch = !ready
    ? 'unavailable'
    : !canBatch
      ? 'needsProject'
      : (report?.batch ?? 'unknown')
  const batchText =
    support === 'needsProject'
      ? t(`${labels}.needsProject`)
      : support === 'configured'
        ? t(`${labels}.batchConfigured`)
        : support === 'history_limit'
          ? t('panel.reviewBatch.historyLimit')
          : support === 'unavailable'
            ? t(`${labels}.batchUnavailable`)
            : t(`panel.settings.draftCoding.state.${support}`)
  return (
    <div ref={root} className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
      <h3 className="font-medium">{t(`${labels}.title`)}</h3>
      <p className="text-sm text-muted wrap-anywhere">{t(`${labels}.hint`)}</p>
      <div>
        <Button
          key={epoch}
          ref={trigger}
          type="button"
          size="sm"
          variant="secondary"
          className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
          disabled={!ready || busy}
          onClick={(event) => void check(event.currentTarget)}
        >
          {t(`${labels}.check`)}
        </Button>
      </div>
      <dl className="grid min-w-0 gap-2 text-sm">
        <div className="rounded-(--bk-radius) border border-border p-2">
          <dt className="font-medium">{t('panel.settings.draftCoding.title')}</dt>
          <dd
            role="status"
            aria-label={t('panel.settings.draftCoding.title')}
            className="text-muted wrap-anywhere"
          >
            {t(`panel.settings.draftCoding.state.${single}`)}
          </dd>
        </div>
        <div className="rounded-(--bk-radius) border border-border p-2">
          <dt className="font-medium">{t(`${labels}.parallelCoding`)}</dt>
          <dd
            role="status"
            aria-label={t(`${labels}.parallelCoding`)}
            className="text-muted wrap-anywhere"
          >
            {t(`panel.settings.draftCoding.state.${parallel}`)}
          </dd>
        </div>
        <div className="rounded-(--bk-radius) border border-border p-2">
          <dt className="font-medium">{t(`${labels}.parallelReview`)}</dt>
          {project && (
            <dd className="text-xs text-muted wrap-anywhere" dir="auto">
              {t(`${labels}.project`, { name: project.name })}
            </dd>
          )}
          <dd
            role="status"
            aria-label={t(`${labels}.parallelReview`)}
            className="text-muted wrap-anywhere"
          >
            {batchText}
          </dd>
        </div>
      </dl>
      <p className="text-sm text-muted wrap-anywhere">{t(`${labels}.usage`)}</p>
    </div>
  )
}
