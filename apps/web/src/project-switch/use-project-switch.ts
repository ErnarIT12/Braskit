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
  const mounted = () => origin.source.isConnected && origin.source.ownerDocument === window.document
  try {
    return (
      mounted() &&
      (!origin.location || origin.location.isPoppedOut() === false) &&
      origin.permits() &&
      mounted()
    )
  } catch {
    return false
  }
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

  // Source/host callbacks can reenter this controller. Retirements may run inside
  // a transition, but a second request or confirmation cannot steal its slot.
  const transition = useRef<object | null>(null)
  const enter = useCallback(() => {
    const previous = transition.current
    const token = previous ?? {}
    if (!previous) transition.current = token
    return {
      token,
      release() {
        if (!previous && transition.current === token) transition.current = null
      },
    }
  }, [])

  const close = useCallback(() => {
    const lease = enter()
    try {
      const old = held.current
      held.current = null
      setPending(null)
      old?.dispose?.()
      return true
    } catch {
      return false
    } finally {
      lease.release()
    }
  }, [enter])

  const cancelFrom = useCallback(
    (root: HTMLElement) => {
      const lease = enter()
      try {
        const attempt = held.current
        if (attempt && root.contains(attempt.origin.source) && held.current === attempt) close()
      } finally {
        lease.release()
      }
    },
    [close, enter],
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
      const lease = enter()
      try {
        const attempt = held.current
        if (
          attempt &&
          (!valid(attempt.ticket, markers, value, store.getState(), client.connection.getState()) ||
            !sourceLive(attempt.origin)) &&
          held.current === attempt &&
          live.current === next
        )
          close()
      } finally {
        lease.release()
      }
    }
    const offRows = store.subscribe(check)
    const offLink = client.connection.subscribe(check)
    check()
    return () => {
      active = false
      live.current = null
      const old = held.current
      held.current = null
      const lease = enter()
      try {
        old?.dispose?.()
      } finally {
        lease.release()
        offRows()
        offLink()
      }
    }
  }, [client, store, value, markers, close, enter])

  const available =
    projects.status === 'ready' && link.status === 'open' && link.session.scopes.includes('read')
  function commit(to: string) {
    // Do not allow another gesture while the old workbench is still mounted.
    committed.current = true
    live.current = null
    choose(to)
  }

  function request(to: string, origin: Origin, expected?: Project) {
    if (transition.current) return
    const lease = enter()
    let installing: Attempt | null = null
    const current = () =>
      transition.current === lease.token && !committed.current && live.current === revision
    const idle = () => current() && held.current === null
    try {
      if (
        !available ||
        !idle() ||
        to === value ||
        (to && !ProjectId.safeParse(to).success) ||
        !sourceLive(origin) ||
        !idle()
      )
        return
      const rows = store.getState(),
        connection = client.connection.getState()
      if (rows !== projects || connection !== link || !idle()) return
      const source = registration(rows, value),
        target = registration(rows, to)
      if (!source || !target || (expected && target !== expected) || !idle()) return
      const exact = (attempt: Attempt | null) =>
        current() &&
        held.current === attempt &&
        store.getState() === rows &&
        client.connection.getState() === connection &&
        registration(rows, value) === source &&
        registration(rows, to) === target &&
        sourceLive(origin) &&
        current() &&
        held.current === attempt
      setChangedIn(null)
      const draftRevision = markers.current()
      if (!exact(null) || markers.current() !== draftRevision || !idle()) return
      if (!draftRevision) {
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
      if (!valid(ticket, markers, value, rows, connection) || !idle()) {
        if (idle()) setChangedIn(markers)
        return
      }
      const attempt: Attempt = { ticket, origin }
      installing = attempt
      held.current = attempt
      const dispose = origin.location?.onChange(() => {
        if (held.current === attempt) close()
      })
      if (held.current !== attempt) {
        dispose?.()
        return
      }
      if (dispose) attempt.dispose = dispose
      if (
        !exact(attempt) ||
        markers.current() !== draftRevision ||
        !current() ||
        held.current !== attempt
      ) {
        if (held.current === attempt) close()
        return
      }
      setPending(attempt)
      installing = null
    } catch {
      if (installing && held.current === installing) close()
    } finally {
      lease.release()
    }
  }
  function confirm(attempt: Attempt) {
    if (transition.current || held.current !== attempt) return
    const lease = enter()
    const current = () =>
      transition.current === lease.token &&
      available &&
      !committed.current &&
      live.current === revision
    const empty = () => current() && held.current === null
    try {
      if (!current() || held.current !== attempt) return
      const { ticket, origin } = attempt
      if (!close() || !empty() || !sourceLive(origin) || !empty()) return
      const rows = store.getState(),
        connection = client.connection.getState()
      if (!valid(ticket, markers, value, rows, connection) || !empty()) return
      const latest = markers.current()
      if (latest && latest !== ticket.revision) {
        setChangedIn(markers)
        return
      }
      if (
        store.getState() !== rows ||
        client.connection.getState() !== connection ||
        !sourceLive(origin) ||
        !empty()
      )
        return
      const final = markers.current()
      if (final && final !== ticket.revision) {
        setChangedIn(markers)
        return
      }
      if (final !== latest || !empty()) return
      commit(ticket.to)
    } finally {
      lease.release()
    }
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
