import { projectsTopic } from '@braskit/contracts'
import type { PanelWindowLocation } from '@braskit/workbench'
import { createContext, useContext, useLayoutEffect, useMemo, type RefObject } from 'react'
import { useSession, useWorkbenchProject } from '../providers.tsx'
import { registration } from '../project-switch/authority.ts'
import { createHandoffAuthority, type ReviewHandoff } from './model.ts'

export const ReviewHandoffContext = createContext<ReviewHandoff | null>(null)

/** Both panels independently prove their current, registered, main-window scope. */
export function useHandoffScope(
  location: PanelWindowLocation | undefined,
  root: RefObject<HTMLElement | null>,
) {
  const context = useContext(ReviewHandoffContext)
  const client = useSession()
  const projectId = useWorkbenchProject()
  const handoff = context?.matches(projectId, client) ? context : null
  // This collection already belongs to the current workbench. Do not start one for a standalone panel.
  const store = handoff && projectId ? client.collection(projectsTopic) : null
  const authority = useMemo(
    () =>
      createHandoffAuthority(() => {
        const element = root.current
        const connection = client.connection.getState()
        if (
          !handoff?.matches(projectId, client) ||
          !store ||
          !projectId ||
          location?.isPoppedOut() !== false ||
          !element?.isConnected ||
          element.ownerDocument !== window.document ||
          connection.status !== 'open' ||
          !connection.session.scopes.includes('read')
        )
          return null
        const project = registration(store.getState(), projectId)
        if (typeof project !== 'object' || !project || project.inspection.status !== 'ok')
          return null
        return { root: element, connection, project }
      }),
    [client, handoff, store, projectId, location, root],
  )
  useLayoutEffect(() => {
    if (!store || !location || !projectId) return
    const stop = authority.start()
    const offLink = client.connection.subscribe(authority.invalidate)
    const offRows = store.subscribe((next, previous) => {
      if (registration(next, projectId) !== registration(previous, projectId))
        authority.invalidate()
    })
    const offDock = location.onChange(authority.invalidate)
    return () => {
      stop()
      offLink()
      offRows()
      offDock()
    }
  }, [authority, client, store, location, projectId])
  return { handoff, authority, projectId, client }
}
