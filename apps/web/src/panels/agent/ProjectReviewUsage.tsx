import {
  agentSessionsTopic,
  getProjectReviewTokenUsage,
  ProjectReviewTokenUsage,
  projectsTopic,
  type Project,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import {
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession } from '../../providers.tsx'

type Measured = Extract<ProjectReviewTokenUsage, { kind: 'reported' }>
type Lease = { value: Measured; wall: number; mono: number }
type State = { owner: object } & (
  | { kind: 'loading' | 'unavailable' }
  | { kind: 'reported'; lease: Lease }
)

function remaining(lease: Lease, owner: Window) {
  const wall = Date.now() - lease.wall
  const mono = owner.performance.now() - lease.mono
  return wall < 0 || mono < 0 ? 0 : lease.value.validForMs - Math.max(wall, mono)
}

export function ProjectReviewUsage({
  project,
  location,
  activityEpoch,
  activeActivity,
}: {
  project: Project
  activityEpoch: object
  activeActivity: RefObject<object>
  location: PanelWindowLocation | undefined
}) {
  const { t, i18n } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const projects = client.collection(projectsTopic)
  const sessions = client.collection(agentSessionsTopic)
  const projectState = projects.getState()
  const sessionState = sessions.getState()
  const [revision, renew] = useReducer((value: number) => value + 1, 0)
  const owner = useMemo(
    () => ({}),
    [
      client,
      connection,
      projects,
      sessions,
      projectState,
      sessionState,
      project,
      location,
      revision,
      activityEpoch,
    ],
  )
  const live = useRef<object | null>(null)
  const pending = useRef<object | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<State | null>(null)
  const hint = useId()

  // Invalidate synchronously, even for removal and rollback in one React batch.
  useLayoutEffect(() => {
    live.current = owner
    function invalidate() {
      if (live.current !== owner) return
      live.current = null
      pending.current = null
      setState(null)
      renew()
    }
    const offLink = client.connection.subscribe(invalidate)
    const offProjects = projects.subscribe(invalidate)
    const offSessions = sessions.subscribe(invalidate)
    const offDock = location?.onChange(invalidate)
    return () => {
      live.current = null
      pending.current = null
      offLink()
      offProjects()
      offSessions()
      offDock?.()
    }
  }, [owner, client, projects, sessions, location])

  function eligible() {
    return (
      activeActivity.current === activityEpoch &&
      connection.status === 'open' &&
      connection.session.scopes.includes('read') &&
      client.connection.getState() === connection &&
      location?.isPoppedOut() === false &&
      projectState.status === 'ready' &&
      projectState.ids.includes(project.id) &&
      projectState.byId[project.id] === project &&
      project.inspection.status === 'ok' &&
      sessionState.status === 'ready' &&
      sessions.getState() === sessionState &&
      projects.getState() === projectState
    )
  }
  async function load(source: HTMLButtonElement) {
    const element = root.current
    const win = element?.ownerDocument.defaultView
    if (
      !element ||
      !win ||
      !element.isConnected ||
      element.ownerDocument !== window.document ||
      !element.contains(source) ||
      pending.current ||
      live.current !== owner ||
      !eligible()
    )
      return
    const attempt = {}
    pending.current = attempt
    const current = () =>
      pending.current === attempt &&
      live.current === owner &&
      eligible() &&
      root.current === element &&
      element.isConnected &&
      element.ownerDocument === window.document
    const wall = Date.now()
    const mono = win.performance.now()
    setState({ owner, kind: 'loading' })
    try {
      const response = await client.rpc.call(getProjectReviewTokenUsage, { projectId: project.id })
      if (!current()) return
      const checked = ProjectReviewTokenUsage.safeParse(response)
      if (checked.success && checked.data.kind === 'reported') {
        const lease = { value: checked.data, wall, mono }
        if (remaining(lease, win) > 0) {
          setState({ owner, kind: 'reported', lease })
          return
        }
      }
      setState({ owner, kind: 'unavailable' })
    } catch {
      if (current()) setState({ owner, kind: 'unavailable' })
    } finally {
      if (pending.current === attempt) pending.current = null
    }
  }

  useLayoutEffect(() => {
    if (state?.kind !== 'reported' || state.owner !== owner) return
    const win = root.current?.ownerDocument.defaultView
    if (!win) return
    let timer: number | undefined
    const check = () => {
      win.clearTimeout(timer)
      if (live.current !== owner) return
      const ms = remaining(state.lease, win)
      if (ms > 0) timer = win.setTimeout(check, ms)
      else setState((prev) => (prev === state ? { owner, kind: 'unavailable' } : prev))
    }
    check()
    win.addEventListener('focus', check)
    win.document.addEventListener('visibilitychange', check)
    return () => {
      win.clearTimeout(timer)
      win.removeEventListener('focus', check)
      win.document.removeEventListener('visibilitychange', check)
    }
  }, [state, owner])

  if (!eligible()) return null
  const current = state?.owner === owner ? state : null
  const win = root.current?.ownerDocument.defaultView
  const measured =
    current?.kind === 'reported' && win && remaining(current.lease, win) > 0
      ? current.lease.value
      : null
  const number = new Intl.NumberFormat(i18n.resolvedLanguage)
  return (
    <div ref={root} className="space-y-1">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-describedby={hint}
        className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
        aria-disabled={current?.kind === 'loading'}
        onClick={(event) => void load(event.currentTarget)}
      >
        {t('panel.activity.projectTokens.show')}
      </Button>
      <p id={hint} className="text-muted">
        {t('panel.activity.projectTokens.hint')}
      </p>
      <p role="status" className="tabular-nums">
        {measured
          ? t('panel.activity.projectTokens.reported', {
              sessions: number.format(measured.contributingSessions),
              input: number.format(measured.inputTokens),
              output: number.format(measured.outputTokens),
            })
          : current
            ? t(
                current.kind === 'loading'
                  ? 'panel.activity.tokenUsage.loading'
                  : 'panel.activity.projectTokens.unavailable',
              )
            : ''}
      </p>
    </div>
  )
}
