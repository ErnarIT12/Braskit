import { projectsTopic } from '@braskit/contracts'
import type { PanelHostApi, PanelWindowLocation } from '@braskit/workbench'
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import { registration } from '../../project-switch/authority.ts'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'

type Grant = { owner: object; id: number; available: boolean }

/** Scope only: never grants a draft, selection or edit by itself. */
export function useDraftNavigationScope(
  location: PanelWindowLocation | undefined,
  visibility: PanelHostApi['panelVisibility'],
  retire: () => void,
) {
  const client = useSession(),
    connection = useConnection(),
    project = useWorkbenchProject()
  const broker = useContext(ReviewHandoffContext),
    route = useContext(ProjectSwitchContext)
  const store = route && project ? client.collection(projectsTopic) : null
  const owner = useMemo(
    () => ({}),
    [
      client,
      connection,
      project,
      broker,
      route?.client,
      route?.value,
      route?.available,
      store,
      location,
      visibility,
    ],
  )
  const live = useRef<Grant | null>(null)
  const nextId = useRef(0)
  const pageActive = useRef(true)
  const windowActive = useRef(true)
  const [grant, setGrant] = useState<Grant>(() => ({ owner, id: 0, available: false }))
  useLayoutEffect(() => {
    let active = true
    function reset(available: boolean) {
      if (!active) return
      const next = { owner, id: ++nextId.current, available }
      live.current = next
      retire()
      if (active && live.current === next) setGrant(next)
    }
    const changed = () => reset(true)
    const unavailable = () => reset(false)
    const pageHide = () => {
      pageActive.current = false
      unavailable()
    }
    const pageShow = () => {
      pageActive.current = true
      changed()
    }
    const blur = () => {
      windowActive.current = false
      unavailable()
    }
    const focus = () => {
      windowActive.current = true
      changed()
    }
    const offLink = client.connection.subscribe(changed)
    const offDock = location?.onChange(changed)
    const offVisibility = visibility?.onChange(changed)
    const offRegistration =
      store && project
        ? store.subscribe((next, previous) => {
            if (registration(next, project) !== registration(previous, project)) changed()
          })
        : undefined
    const offBroker =
      project !== null
        ? broker?.subscribe(() => {
            if (!broker.matches(project, client)) unavailable()
          })
        : undefined
    document.addEventListener('visibilitychange', changed)
    window.addEventListener('pagehide', pageHide)
    window.addEventListener('pageshow', pageShow)
    window.addEventListener('blur', blur)
    window.addEventListener('focus', focus)
    changed()
    return () => {
      active = false
      if (live.current?.owner === owner) live.current = null
      offLink()
      offDock?.()
      offVisibility?.()
      offRegistration?.()
      offBroker?.()
      document.removeEventListener('visibilitychange', changed)
      window.removeEventListener('pagehide', pageHide)
      window.removeEventListener('pageshow', pageShow)
      window.removeEventListener('blur', blur)
      window.removeEventListener('focus', focus)
    }
  }, [owner, client, location, visibility, store, project, broker, retire])
  const previousRoute = useRef(route)
  useLayoutEffect(() => {
    const previous = previousRoute.current
    previousRoute.current = route
    if (!previous || previous === route) return
    const before = live.current
    let valid = false
    try {
      valid = !!route && previous.permitsScope()
    } catch {
      /* unavailable */
    }
    if (!valid && live.current === before) {
      const next = { owner, id: ++nextId.current, available: true }
      live.current = next
      retire()
      if (live.current === next) setGrant(next)
    }
  }, [route, owner, retire])
  function current(): boolean {
    return (
      grant.available &&
      grant.owner === owner &&
      live.current === grant &&
      pageActive.current &&
      windowActive.current
    )
  }
  function permits(): boolean {
    try {
      return (
        current() &&
        location?.isPoppedOut() === false &&
        visibility?.isVisible() === true &&
        document.visibilityState === 'visible' &&
        client.connection.getState() === connection &&
        (!route ||
          (route.client === client &&
            route.value === (project ?? '') &&
            route.available &&
            route.permitsScope())) &&
        (!store || !project || !!registration(store.getState(), project)) &&
        (project === null || !broker || broker.matches(project, client)) &&
        current()
      )
    } catch {
      return false
    }
  }
  return { id: grant.id, current, permits }
}
