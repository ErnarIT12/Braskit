import type { ClientSession } from '@braskit/client-core'
import { getDraftCodingStatus, getReviewAvailability } from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import type { PanelWindowLocation } from '@braskit/workbench'
import { act, cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { createReviewHandoff, projectChoice } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { runsPanel } from './RunsPanel.tsx'

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const refresh = () => screen.getByRole('button', { name: 'Refresh run status' })
const status = () => screen.getByRole('status', { name: 'Draft Coding run status' })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setup(response: () => Promise<unknown>, initial: string | null = alpha) {
  const h = fakeProjectsSession([
    project(alpha, 'Alpha workspace'),
    project(beta, 'Beta workspace'),
  ])
  const snapshots = vi.fn(response)
  const call = vi.fn((method: { name: string }, params: unknown) => {
    if (method.name === getReviewAvailability.name) return Promise.resolve({ configured: false })
    if (method.name === getDraftCodingStatus.name) {
      expect(params).toEqual({ projectId: alpha })
      return snapshots()
    }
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
  const Panel = runsPanel.component
  function tree(id: string | null) {
    return (
      <AppProviders session={client} i18n={i18n}>
        <WorkbenchProjectContext value={id}>
          <ReviewHandoffContext value={broker}>
            <Panel
              panelId="runs"
              params={{}}
              api={{ setTitle() {}, close() {}, updateParams() {}, windowLocation: location }}
            />
          </ReviewHandoffContext>
        </WorkbenchProjectContext>
      </AppProviders>
    )
  }
  const view = render(tree(initial))
  return {
    ...h,
    ...view,
    snapshots,
    call,
    client,
    broker,
    choose: projectChoice(broker, (id) => view.rerender(tree(id))),
    move,
    user: userEvent.setup(),
  }
}

test('Runs is one real dock placed beside other tools, with explicit snapshot and neutral stage rail', async () => {
  expect(runsPanel.defaultPlacement).toBe('right')
  expect(runsPanel.multiInstance).toBe(false)
  let data: unknown = { kind: 'none' }
  const h = setup(async () => data)
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(status().textContent).toBe('Run status has not been checked.')
  expect(screen.getByText('Alpha workspace')).toBeTruthy()
  expect(screen.queryByText('Beta workspace')).toBeNull()
  expect(h.container.textContent).not.toContain('C:\\work\\')
  const control = refresh()
  await h.user.click(control)
  await screen.findByText(/No active run is reported/)
  expect(refresh()).toBe(control)
  expect(h.snapshots).toHaveBeenCalledTimes(1)
  expect(h.container.querySelector('[aria-current="step"]')).toBeNull()
  for (const phase of ['begin', 'awaiting', 'propose'] as const) {
    data = { kind: 'active', phase }
    await h.user.click(refresh())
    expect(h.container.querySelectorAll('[aria-current="step"]')).toHaveLength(1)
  }
  expect(screen.getByText('Proposal request').getAttribute('aria-current')).toBe('step')
  data = { kind: 'draining' }
  await h.user.click(refresh())
  await screen.findByText(/transport cleanup is still pending/)
  expect(h.container.querySelector('[aria-current="step"]')).toBeNull()
  expect(h.snapshots).toHaveBeenCalledTimes(5)
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('unsupported result does not render secret content or invented execution', async () => {
  const h = setup(async () => ({ kind: 'active', phase: 'begin', task: 'PRIVATE_FIXTURE' }))
  await h.user.click(refresh())
  await screen.findByText('Run status is unavailable.')
  expect(h.container.textContent).not.toContain('PRIVATE_FIXTURE')
  expect(h.container.querySelector('[aria-current="step"]')).toBeNull()
  expect(h.snapshots).toHaveBeenCalledOnce()
})

test.each(['project', 'registration', 'connection', 'dock'] as const)(
  'a stale response cannot cross %s retirement even before a React commit',
  async (event) => {
    const pending = Promise.withResolvers<unknown>()
    const h = setup(() => pending.promise)
    const oldLink = h.connection.getState()
    const old = refresh()
    act(() => {
      old.click()
      old.click()
    })
    expect(h.snapshots).toHaveBeenCalledOnce()
    act(() => {
      if (event === 'project') {
        h.choose(beta)
        expect(h.broker.matches(alpha, h.client)).toBe(false)
      } else if (event === 'registration') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [project(alpha, 'Alpha workspace')] })
      } else if (event === 'connection') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(oldLink, true)
      } else {
        h.move(true)
        h.move(false)
      }
    })
    await act(async () => pending.resolve({ kind: 'active', phase: 'begin' }))
    expect(h.container.querySelector('[aria-current="step"]')).toBeNull()
    expect(status().textContent).not.toContain('processing the instruction')
    expect(h.snapshots).toHaveBeenCalledOnce()
  },
)

test('shared workbench and read-only connection do not call the status endpoint', async () => {
  const shared = setup(async () => ({ kind: 'active', phase: 'begin' }), null)
  expect(refresh()).toHaveProperty('disabled', true)
  expect(shared.snapshots).not.toHaveBeenCalled()
  shared.unmount()
  const h = setup(async () => ({ kind: 'active', phase: 'begin' }))
  const link = h.connection.getState()
  if (link.status !== 'open') throw Error('Expected open test connection')
  act(() =>
    h.connection.setState({ ...link, session: { ...link.session, scopes: ['read'] } }, true),
  )
  expect(refresh()).toHaveProperty('disabled', true)
  await h.user.click(refresh())
  expect(h.snapshots).not.toHaveBeenCalled()
})

test('snapshot expires without another request or implying a terminal outcome', async () => {
  const h = setup(async () => ({ kind: 'active', phase: 'awaiting' }))
  vi.useFakeTimers()
  await act(async () => refresh().click())
  expect(status().textContent).toContain('waiting for your Continue action')
  act(() => vi.advanceTimersByTime(10_000))
  expect(status().textContent).toContain('Snapshot expired.')
  expect(h.container.querySelector('[aria-current="step"]')).toBeNull()
  expect(h.snapshots).toHaveBeenCalledOnce()
})

test.each(['project', 'registration', 'connection', 'dock'] as const)(
  'an old enabled button cannot remint a snapshot after %s ABA before React commits',
  async (event) => {
    const h = setup(async () => ({ kind: 'active', phase: 'begin' }))
    const oldLink = h.connection.getState()
    const old = refresh()
    expect(old).toHaveProperty('disabled', false)
    act(() => {
      if (event === 'project') {
        projectChoice(h.broker, () => {})(beta)
        expect(h.broker.matches(alpha, h.client)).toBe(false)
      } else if (event === 'registration') {
        h.confirm({ remove: [alpha] })
        h.confirm({ upsert: [project(alpha, 'Alpha workspace')] })
      } else if (event === 'connection') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(oldLink, true)
      } else {
        h.move(true)
        h.move(false)
      }
      // The project-choice seam has not committed a new context. External-store
      // updates may instead commit early; then the retired node must be detached.
      if (event === 'project') expect(old.isConnected).toBe(true)
      if (old.isConnected) expect(old).toHaveProperty('disabled', false)
      old.click()
    })
    expect(h.snapshots).not.toHaveBeenCalled()
    expect(old.isConnected).toBe(false)
    if (event === 'project') h.choose(beta)
    else {
      await h.user.click(refresh())
      await screen.findByText(/processing the instruction request/)
      expect(h.snapshots).toHaveBeenCalledOnce()
    }
  },
)
