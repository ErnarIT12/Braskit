import { act, cleanup, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { projectChoice } from '../../review-handoff/model.ts'
import { project } from '../projects/fake-session.ts'
import { alpha, beta, refresh, status, setup } from './runs-test-fixture.tsx'
import { runsPanel } from './RunsPanel.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('Runs is one real dock placed beside other tools, with explicit snapshot and neutral stage rail', async () => {
  expect(runsPanel.defaultPlacement).toBe('right')
  expect(runsPanel.multiInstance).toBe(false)
  let data: unknown = { kind: 'none' }
  const h = setup(async () => data)
  expect(h.snapshots).not.toHaveBeenCalled()
  expect(screen.getByRole('combobox', { name: 'Run view' })).toHaveProperty('value', 'single')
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
  const viewMode = screen.getByRole('combobox', { name: 'Run view' })
  expect(viewMode).toHaveProperty('value', 'overview')
  expect(screen.getByRole('status', { name: 'Across-project coding status' }).textContent).toBe(
    'Project status has not been checked.',
  )
  expect(shared.overviewSnapshots).not.toHaveBeenCalled()
  await shared.user.selectOptions(viewMode, 'single')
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
