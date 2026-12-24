import type { ClientSession } from '@braskit/client-core'
import {
  getCodingProjectOverview,
  getDraftCodingStatus,
  getParallelDraftCodingStatus,
  getReviewAvailability,
  type Project,
} from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import type { PanelVisibility, PanelWindowLocation } from '@braskit/workbench'
import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, vi } from 'vitest'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { ProjectSwitcher } from '../../project-switch/ProjectSwitcher.tsx'
import { createDraftMarkers } from '../../project-switch/drafts.ts'
import { createReviewHandoff, projectChoice } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { runsPanel } from './RunsPanel.tsx'

export const alpha = '00000000-0000-4000-8000-000000000001'
export const beta = '00000000-0000-4000-8000-000000000002'
export const refresh = () => screen.getByRole('button', { name: 'Refresh run status' })
export const status = () => screen.getByRole('status', { name: 'Draft Coding run status' })
export function setup(
  response: () => Promise<unknown>,
  initial: string | null = alpha,
  withVisibility = true,
  parallelResponse: () => Promise<unknown> = async () => ({ kind: 'none' }),
  options: {
    overviewResponse?: (params: unknown) => Promise<unknown>
    projects?: readonly Project[]
    withSwitcher?: boolean
    composerCall?: (method: { name: string }, params: unknown) => Promise<unknown>
  } = {},
) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const h = fakeProjectsSession(
    options.projects ?? [project(alpha, 'Alpha workspace'), project(beta, 'Beta workspace')],
  )
  const snapshots = vi.fn(response)
  const parallelSnapshots = vi.fn(parallelResponse)
  const overviewSnapshots = vi.fn(
    options.overviewResponse ?? (async (_params: unknown) => ({ rows: [] })),
  )
  const call = vi.fn((method: { name: string }, params: unknown) => {
    if (method.name === getReviewAvailability.name) return Promise.resolve({ configured: false })
    if (method.name === getDraftCodingStatus.name) {
      expect(params).toEqual({ projectId: alpha })
      return snapshots()
    }
    if (method.name === getParallelDraftCodingStatus.name) {
      expect(params).toEqual({ projectId: alpha })
      return parallelSnapshots()
    }
    if (method.name === getCodingProjectOverview.name) return overviewSnapshots(params)
    if (options.composerCall) return options.composerCall(method, params)
    throw new Error('Unexpected test RPC')
  })
  const client = { ...h.session, rpc: { call } } as unknown as ClientSession
  const broker = createReviewHandoff(alpha, client)
  const i18n = createI18n('en')
  let outside = false
  const listeners = new Set<(outside: boolean) => void>()
  const location: PanelWindowLocation = {
    isPoppedOut: () => outside,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  function move(next: boolean) {
    outside = next
    for (const listener of listeners) listener(next)
  }
  let visible = true
  const visibilityListeners = new Set<(visible: boolean) => void>()
  const panelVisibility: PanelVisibility = {
    isVisible: () => visible,
    onChange(listener) {
      visibilityListeners.add(listener)
      return () => void visibilityListeners.delete(listener)
    },
  }
  function show(next: boolean) {
    visible = next
    for (const listener of visibilityListeners) listener(next)
  }
  const Panel = runsPanel.component
  const markers = createDraftMarkers()
  const chosen = vi.fn()
  function tree(id: string | null) {
    const content = (
      <WorkbenchProjectContext value={id}>
        <ReviewHandoffContext value={broker}>
          <Panel
            panelId="runs"
            params={{}}
            api={{
              setTitle() {},
              close() {},
              updateParams() {},
              windowLocation: location,
              ...(withVisibility && { panelVisibility }),
            }}
          />
        </ReviewHandoffContext>
      </WorkbenchProjectContext>
    )
    return (
      <AppProviders session={client} i18n={i18n}>
        {options.withSwitcher ? (
          <ProjectSwitcher client={client} value={id ?? ''} markers={markers} choose={chosen}>
            {content}
          </ProjectSwitcher>
        ) : (
          content
        )}
      </AppProviders>
    )
  }
  const view = render(tree(initial))
  return {
    ...h,
    ...view,
    snapshots,
    parallelSnapshots,
    overviewSnapshots,
    chosen,
    markers,
    call,
    client,
    broker,
    choose: projectChoice(broker, (id) => view.rerender(tree(id))),
    remount() {
      view.unmount()
      return render(tree(alpha))
    },
    move,
    show,
    user: userEvent.setup(),
  }
}
