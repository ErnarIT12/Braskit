import type { ClientSession } from '@braskit/client-core'
import {
  getDraftCodingAvailability,
  getParallelDraftCodingAvailability,
  getReviewAvailability,
  getReviewBatchSupport,
} from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { DraftCodingConnection } from './DraftCodingConnection.tsx'
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
const alpha = project('00000000-0000-4000-8000-000000000001', 'Alpha')
const beta = project('00000000-0000-4000-8000-000000000002', 'Beta')
function setup(
  options: { shared?: boolean; readOnly?: boolean; missing?: boolean; language?: 'en' | 'ru' } = {},
) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const base = fakeProjectsSession([
    options.missing
      ? { ...alpha, inspection: { ...alpha.inspection, status: 'missing' as const } }
      : alpha,
    beta,
  ])
  if (options.readOnly) {
    const link = base.connection.getState()
    if (link.status === 'open')
      base.connection.setState({ ...link, session: { ...link.session, scopes: ['read'] } }, true)
  }
  const call = vi.fn(async (method: { name: string }, _params: unknown): Promise<unknown> => {
    switch (method.name) {
      case getReviewAvailability.name:
        return { configured: false }
      case getDraftCodingAvailability.name:
        return { configured: true }
      case getParallelDraftCodingAvailability.name:
        return { configured: false }
      case getReviewBatchSupport.name:
        return { status: 'history_limit' }
      default:
        throw Error('Unexpected local RPC')
    }
  })
  const session = { ...base.session, rpc: { call } } as unknown as ClientSession
  let popped = false,
    visible = true,
    routeAllowed = true,
    scope: string | null = options.shared ? null : alpha.id,
    instance = 0
  const locationListeners = new Set<(outside: boolean) => void>(),
    visibilityListeners = new Set<(visible: boolean) => void>()
  const location = {
    isPoppedOut: () => popped,
    onChange(fn: (outside: boolean) => void) {
      locationListeners.add(fn)
      return () => void locationListeners.delete(fn)
    },
  }
  const visibility = {
    isVisible: vi.fn(() => visible),
    onChange(fn: (visible: boolean) => void) {
      visibilityListeners.add(fn)
      return () => void visibilityListeners.delete(fn)
    },
  }
  const show = (next: boolean) => {
    visible = next
    for (const fn of visibilityListeners) fn(next)
  }
  const move = (next: boolean) => {
    popped = next
    for (const fn of locationListeners) fn(next)
  }
  const i18n = createI18n(options.language ?? 'en')
  const tree = () => (
    <AppProviders session={session} i18n={i18n}>
      <ProjectSwitchContext
        value={
          scope === null
            ? null
            : {
                client: session,
                value: scope,
                available: true,
                permitsScope: () => routeAllowed,
                cancelFrom() {},
                requestRow() {},
              }
        }
      >
        <WorkbenchProjectContext value={scope}>
          <DraftCodingConnection key={instance} location={location} visibility={visibility} />
        </WorkbenchProjectContext>
      </ProjectSwitchContext>
    </AppProviders>
  )
  const view = render(tree())
  return {
    ...base,
    ...view,
    call,
    show,
    move,
    visibility,
    setRoute(value: boolean) {
      routeAllowed = value
    },
    choose(value: string | null) {
      scope = value
      view.rerender(tree())
    },
    remount() {
      instance++
      view.rerender(tree())
    },
    manual: () =>
      call.mock.calls
        .filter(([method]) => method.name !== getReviewAvailability.name)
        .map(([method, params]) => [method.name, params]),
    user: userEvent.setup(),
  }
}
const button = () => screen.getByRole('button', { name: 'Check AI modes' })
const single = () => screen.getByRole('status', { name: 'Draft Coding (API)' })
const pair = () => screen.getByRole('status', { name: 'Compare two coding proposals (API)' })
const batch = () => screen.getByRole('status', { name: 'Parallel text Review' })
const modes = [
  [getDraftCodingAvailability.name, {}],
  [getParallelDraftCodingAvailability.name, {}],
]
test('one explicit check reads exact local config and current project history support, never an account or provider', async () => {
  const h = setup()
  expect(h.manual()).toEqual([])
  expect(single().textContent).toBe('Configuration not checked')
  await h.user.click(button())
  await waitFor(() =>
    expect(single().textContent).toBe('Configured on the server; API access not verified'),
  )
  expect(pair().textContent).toBe('Not configured on this server')
  expect(batch().textContent).toBe(resources.en.translation.panel.reviewBatch.historyLimit)
  expect(h.manual()).toEqual([...modes, [getReviewBatchSupport.name, { projectId: alpha.id }]])
  expect(screen.getByText('Project: Alpha')).toBeTruthy()
  expect(h.dispatch).not.toHaveBeenCalled()
})
test('older server invalid or missing results remain unavailable without discarding a valid sibling', async () => {
  const h = setup()
  h.call.mockImplementation(async (method) => {
    if (method.name === getDraftCodingAvailability.name) return { configured: false }
    if (method.name === getParallelDraftCodingAvailability.name) throw Error('unknown method')
    if (method.name === getReviewBatchSupport.name) return { status: 'account_quota' }
    return { configured: false }
  })
  await h.user.click(button())
  await waitFor(() => expect(single().textContent).toBe('Not configured on this server'))
  expect(pair().textContent).toBe('Configuration status unavailable')
  expect(batch().textContent).toBe('Parallel Review support is unavailable or uncertain.')
  expect(h.manual()).toHaveLength(3)
})
test.each([{ shared: true }, { readOnly: true }, { missing: true }] as const)(
  'global config remains readable but ineligible project support is not requested (%o)',
  async (options) => {
    const h = setup(options)
    await h.user.click(button())
    await waitFor(() => expect(pair().textContent).toBe('Not configured on this server'))
    expect(batch().textContent).toBe(
      'Select an inspected project with read and write access to check parallel Review.',
    )
    expect(h.manual()).toEqual(modes)
  },
)
test('unresolved group cannot overlap through remount; stale completion is ignored and fresh manual check works', async () => {
  const h = setup()
  const old = Promise.withResolvers<unknown>()
  h.call.mockImplementation(async (method) =>
    method.name === getDraftCodingAvailability.name
      ? old.promise
      : method.name === getReviewBatchSupport.name
        ? { status: 'configured' }
        : { configured: false },
  )
  await h.user.click(button())
  expect(h.manual()).toHaveLength(3)
  h.remount()
  expect(button()).toHaveProperty('disabled', true)
  fireEvent.click(button())
  expect(h.manual()).toHaveLength(3)
  await act(async () => old.resolve({ configured: true }))
  await waitFor(() => expect(button()).toHaveProperty('disabled', false))
  expect(single().textContent).toBe('Configuration not checked')
  await h.user.click(button())
  await waitFor(() =>
    expect(single().textContent).toBe('Configured on the server; API access not verified'),
  )
  expect(h.manual()).toHaveLength(6)
})
test('a throwing scope probe after a physical read starts retires the group without releasing it early', async () => {
  const h = setup()
  const old = Promise.withResolvers<unknown>()
  h.call.mockImplementation(async (method) => {
    if (method.name === getDraftCodingAvailability.name) {
      h.visibility.isVisible.mockImplementationOnce(() => {
        throw Error('scope unavailable')
      })
      return old.promise
    }
    return { configured: false }
  })
  await h.user.click(button())
  expect(h.manual()).toEqual([modes[0]])
  h.remount()
  expect(button()).toHaveProperty('disabled', true)
  fireEvent.click(button())
  expect(h.manual()).toHaveLength(1)
  await act(async () => old.resolve({ configured: true }))
  await waitFor(() => expect(button()).toHaveProperty('disabled', false))
  expect(single().textContent).toBe('Configuration not checked')
})
test.each(['connection', 'visibility', 'dock', 'project', 'registration'] as const)(
  'same-turn %s retires all returned modes, without permitting duplicate reads',
  async (change) => {
    const h = setup()
    const old = Promise.withResolvers<unknown>()
    h.call.mockImplementation(async (method) =>
      method.name === getDraftCodingAvailability.name
        ? old.promise
        : method.name === getReviewBatchSupport.name
          ? { status: 'configured' }
          : { configured: true },
    )
    await h.user.click(button())
    const stale = button()
    act(() => {
      if (change === 'connection') {
        const link = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(link, true)
      } else if (change === 'visibility') {
        h.show(false)
        h.show(true)
      } else if (change === 'dock') {
        h.move(true)
        h.move(false)
      } else if (change === 'project') h.choose(beta.id)
      else {
        h.confirm({ remove: [alpha.id] })
        h.confirm({ upsert: [alpha] })
      }
    })
    expect(stale.isConnected).toBe(false)
    expect(button()).not.toBe(stale)
    fireEvent.click(stale)
    expect(h.manual()).toHaveLength(3)
    await act(async () => old.resolve({ configured: true }))
    expect(single().textContent).not.toContain('Configured on')
    expect(pair().textContent).not.toContain('Configured on')
    expect(batch().textContent).not.toContain('Support reported')
    expect(h.manual()).toHaveLength(3)
  },
)
test('route retired reentrantly during the visibility probe cannot mint a group', async () => {
  const h = setup()
  h.visibility.isVisible.mockImplementationOnce(() => {
    h.setRoute(false)
    return true
  })
  fireEvent.click(button())
  expect(h.manual()).toEqual([])
  h.setRoute(true)
  h.choose(alpha.id)
  await h.user.click(button())
  await waitFor(() => expect(h.manual()).toHaveLength(3))
})
test('Russian labels show a local configuration snapshot', async () => {
  const h = setup({ language: 'ru' })
  const s = resources.ru.translation.panel.settings
  await h.user.click(screen.getByRole('button', { name: s.modeCapabilities.check }))
  await waitFor(() =>
    expect(screen.getByRole('status', { name: s.draftCoding.title }).textContent).toBe(
      s.draftCoding.state.configured,
    ),
  )
  expect(screen.getByRole('status', { name: s.modeCapabilities.parallelCoding }).textContent).toBe(
    s.draftCoding.state.notConfigured,
  )
  expect(screen.getByRole('status', { name: s.modeCapabilities.parallelReview }).textContent).toBe(
    resources.ru.translation.panel.reviewBatch.historyLimit,
  )
})
