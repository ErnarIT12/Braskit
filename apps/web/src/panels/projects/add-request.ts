import type { WorkbenchApi } from '@braskit/workbench'
import { createStore } from 'zustand/vanilla'

/**
 * Lets a command ask the panel to start adding a project. The panel may not exist yet when the
 * command runs, so the request waits here until a panel takes it.
 */
export const addRequests = createStore<{ pending: boolean }>(() => ({ pending: false }))

export function requestAddProject(): void {
  addRequests.setState({ pending: true })
}

/** Shows the projects panel and starts adding a project in it. */
export function openAddProject(workbench: Pick<WorkbenchApi, 'openPanel'>): void {
  workbench.openPanel('projects')
  requestAddProject()
}
