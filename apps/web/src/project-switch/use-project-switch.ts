import type { ClientSession } from '@braskit/client-core'
import { ProjectId, projectsTopic, type Project } from '@braskit/contracts'
import type { PanelWindowLocation } from '@braskit/workbench'
import { createContext, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { registration, valid, type Ticket } from './authority.ts'
import type { DraftMarkers } from './drafts.ts'

type Origin = {
  source: HTMLElement
  permits(): boolean
  location?: PanelWindowLocation
}
type Attempt = { ticket: Ticket; origin: Origin; dispose?: () => void }
type RowRoute = {
  client: ClientSession
  value: string
  available: boolean
  permitsScope(): boolean
  cancelFrom(root: HTMLElement): void
  requestRow(
    project: Project,
    source: HTMLButtonElement,
    location: PanelWindowLocation,
    permits: () => boolean,
  ): void
}

export const ProjectSwitchContext = createContext<RowRoute | null>(null)

function sourceLive(origin: Origin) {
  return (
    origin.source.isConnected &&
    origin.source.ownerDocument === window.document &&
    (!origin.location || origin.location.isPoppedOut() === false) &&
    origin.permits()
  )
}

/** One main-shell controller owns both entry points and the sole discard confirmation. */
export function useProjectSwitchController({
  client,
  value,
  markers,
  choose,
}: {
  client: ClientSession
  value: string
  markers: DraftMarkers
  choose(id: string): void
}) {
  const store = client.collection(projectsTopic)
  const projects = useStore(store)
  const link = useStore(client.connection)
  const held = useRef<Attempt | null>(null)
  const [pending, setPending] = useState<Attempt | null>(null)
  const [changedIn, setChangedIn] = useState<DraftMarkers | null>(null)
  const [revision, setRevision] = useState<object>(() => ({}))
  const live = useRef<object | null>(null)
  const committed = useRef(false)

  const close = useCallback(() => {
    const old = held.current
    held.current = null
    old?.dispose?.()
    setPending(null)
  }, [])

  const cancelFrom = useCallback(
    (root: HTMLElement) => {
      const attempt = held.current
      if (attempt && root.contains(attempt.origin.source)) close()
    },
    [close],
  )

  useLayoutEffect(() => {
    let active = true
    committed.current = false
    close()
    function check() {
      if (!active) return
      // A remove/rollback, reconnect or row replacement retires earlier rendered gestures
      // even if React sees only the restored state at the end of a batch.
      const next = {}
      live.current = next
      setRevision(next)
      const attempt = held.current
      if (
        attempt &&
        (!valid(attempt.ticket, markers, value, store.getState(), client.connection.getState()) ||
          !sourceLive(attempt.origin))
      )
        close()
    }
    const offRows = store.subscribe(check)
    const offLink = client.connection.subscribe(check)
    check()
    return () => {
      active = false
      live.current = null
      const old = held.current
      held.current = null
      old?.dispose?.()
      offRows()
      offLink()
    }
  }, [client, store, value, markers, close])

  const available =
    projects.status === 'ready' && link.status === 'open' && link.session.scopes.includes('read')
  function commit(to: string) {
    // Do not allow another gesture while the old workbench is still mounted.
    committed.current = true
    live.current = null
    choose(to)
  }

  function request(to: string, origin: Origin, expected?: Project) {
    if (
      !available ||
      committed.current ||
      live.current !== revision ||
      to === value ||
      held.current ||
      (to && !ProjectId.safeParse(to).success) ||
      !sourceLive(origin)
    )
      return
    const rows = store.getState()
    const connection = client.connection.getState()
    if (rows !== projects || connection !== link || live.current !== revision) return
    const source = registration(rows, value),
      target = registration(rows, to)
    if (!source || !target || (expected && target !== expected)) return
    setChangedIn(null)
    const draftRevision = markers.current()
    if (!draftRevision) {
      // The very same ownership and registration checks apply to a clean workbench.
      commit(to)
      return
    }
    const ticket: Ticket = {
      markers,
      revision: draftRevision,
      connection,
      from: value,
      source,
      to,
      target,
    }
    if (!valid(ticket, markers, value, rows, connection)) {
      setChangedIn(markers)
      return
    }
    const attempt: Attempt = { ticket, origin }
    held.current = attempt
    const dispose = origin.location?.onChange(() => {
      if (held.current === attempt) close()
    })
    if (held.current !== attempt) {
      dispose?.()
      return
    }
    if (dispose) attempt.dispose = dispose
    setPending(attempt)
  }

  function confirm(attempt: Attempt) {
    if (held.current !== attempt) return
    const { ticket, origin } = attempt
    close()
    if (
      committed.current ||
      !sourceLive(origin) ||
      !valid(ticket, markers, value, store.getState(), client.connection.getState())
    )
      return
    const latest = markers.current()
    if (latest && latest !== ticket.revision) {
      setChangedIn(markers)
      return
    }
    commit(ticket.to)
  }

  const dialog = pending && valid(pending.ticket, markers, value, projects, link) ? pending : null
  const rowRoute: RowRoute = {
    client,
    value,
    available: available && !dialog,
    // Read-only callers in the Shared workbench have no project handoff broker. Never grant
    // them a new scope-dependent read after commit(), even before React remounts the workspace.
    permitsScope() {
      return (
        available &&
        !committed.current &&
        live.current === revision &&
        store.getState() === projects &&
        client.connection.getState() === link &&
        !committed.current &&
        live.current === revision
      )
    },
    cancelFrom,
    requestRow(project, source, location, permits) {
      request(project.id, { source, location, permits }, project)
    },
  }
  return {
    projects,
    available,
    rowRoute,
    dialog,
    changed: changedIn === markers,
    close,
    confirm,
    requestSelector(to: string, source: HTMLSelectElement, permits: () => boolean) {
      request(to, { source, permits })
    },
  }
}
