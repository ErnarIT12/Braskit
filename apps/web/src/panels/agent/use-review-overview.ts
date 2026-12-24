import type {
  ClientSession,
  CollectionState,
  CollectionStore,
  ConnectionState,
} from '@braskit/client-core'
import type { AgentSession, Project } from '@braskit/contracts'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { registration } from '../../project-switch/authority.ts'
import { summarizeReviewProjects } from './review-activity.ts'

type Options = {
  client: ClientSession
  connection: ConnectionState
  projectStore: CollectionStore<Project>
  sessionStore: CollectionStore<AgentSession>
  projects: CollectionState<Project>
  sessions: CollectionState<AgentSession>
  projectId: string
  shared: boolean
  location: PanelWindowLocation | undefined
  root: RefObject<HTMLDivElement | null>
  expanded: boolean
  docked: boolean
  permitsDock(): boolean
  blocked: boolean
  busy(): boolean
  focus(): void
  choose(id: string): void
}

/** Hold pair edits synchronously, including while React has not committed an input event. */
export function useReviewBatchEditing() {
  const [editing, setEditing] = useState(false)
  const held = useRef(false)
  const report = useCallback((next: boolean) => {
    if (held.current === next) return
    held.current = next
    setEditing(next)
  }, [])
  return { editing, held, report }
}

/** The overview owns only a read-only navigation lease, not drafts or RPC authority. */
export function useReviewOverview(options: Options) {
  const {
    client,
    connection,
    projectStore,
    sessionStore,
    projects,
    sessions,
    projectId,
    shared,
    location,
    root,
    expanded,
    docked,
    permitsDock,
    blocked,
    busy,
    choose,
    focus,
  } = options
  const [owner, setOwner] = useState<object | null>(null)
  const held = useRef<object | null>(null)
  const [revision, setRevision] = useState<object>(() => ({}))
  const liveRevision = useRef(revision)
  const close = useCallback(() => {
    held.current = null
    setOwner(null)
  }, [])
  useLayoutEffect(() => {
    function invalidate() {
      const next = {}
      liveRevision.current = next
      setRevision(next)
    }
    function retire() {
      close()
      invalidate()
    }
    retire()
    const offConnection = client.connection.subscribe(retire)
    const offProjects = projectStore.subscribe((next, previous) => {
      if (next.status !== previous.status) retire()
      else invalidate()
    })
    const offSessions = sessionStore.subscribe((next, previous) => {
      if (next.status !== previous.status) retire()
      else invalidate()
    })
    const offLocation = location?.onChange(retire)
    return () => {
      held.current = null
      liveRevision.current = {}
      offConnection()
      offProjects()
      offSessions()
      offLocation?.()
    }
  }, [client, projectStore, sessionStore, projectId, shared, location, close])

  const available =
    shared &&
    docked &&
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    projects.status === 'ready' &&
    sessions.status === 'ready'
  const active = available && expanded && owner !== null
  const summary = useMemo(
    () =>
      active
        ? summarizeReviewProjects(
            projects.ids.flatMap((id) => projects.byId[id] ?? []),
            sessions.ids.flatMap((id) => sessions.byId[id] ?? []),
          )
        : null,
    [active, projects, sessions],
  )

  function permits(source: HTMLButtonElement) {
    const element = root.current
    return (
      available &&
      expanded &&
      !blocked &&
      !busy() &&
      liveRevision.current === revision &&
      permitsDock() &&
      element?.isConnected === true &&
      element.ownerDocument === window.document &&
      source.isConnected &&
      element.contains(source) &&
      source.ownerDocument === window.document &&
      client.connection.getState() === connection &&
      projectStore.getState() === projects &&
      sessionStore.getState() === sessions
    )
  }
  function inspectable(id: string) {
    const row = registration(projects, id)
    return typeof row === 'object' && row !== null && row.inspection.status === 'ok'
  }
  function chooseProject(id: string) {
    if (!shared || blocked || busy()) return false
    const row = registration(projectStore.getState(), id)
    if (!row || (typeof row === 'object' && row.inspection.status !== 'ok')) return false
    close()
    choose(id)
    return true
  }

  return {
    active,
    close,
    chooseProject,
    panel: available
      ? {
          summary,
          blocked,
          onToggle(source: HTMLButtonElement) {
            if (!permits(source) || held.current !== owner) return false
            if (owner) close()
            else {
              const ticket = {}
              held.current = ticket
              setOwner(ticket)
            }
            return true
          },
          canInspect(id: string) {
            return !blocked && inspectable(id)
          },
          onInspect(id: string, source: HTMLButtonElement) {
            if (
              !owner ||
              held.current !== owner ||
              !permits(source) ||
              !summary?.some((row) => row.projectKey === id) ||
              !inspectable(id)
            )
              return
            if (registration(projectStore.getState(), id) !== registration(projects, id)) return
            // Retire before the caller changes the project, including a same-project choice.
            if (chooseProject(id)) focus()
          },
        }
      : undefined,
  }
}
