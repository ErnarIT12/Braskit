import type { ClientSession } from '@braskit/client-core'
import { getReviewAvailability } from '@braskit/contracts'

import { createI18n, resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { fakeProjectsSession, project } from '../projects/fake-session.ts'
import { UsageLimits } from './UsageLimits.tsx'
import { createReviewHandoff, projectChoice } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
const workbench = vi.hoisted(() => ({ current: undefined as unknown }))
vi.mock('@braskit/workbench/react', async (importActual) => ({
  ...(await importActual<typeof import('@braskit/workbench/react')>()),
  useWorkbench: () => workbench.current,
}))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
const alpha = project('00000000-0000-4000-8000-000000000001', 'Alpha')
const beta = project('00000000-0000-4000-8000-000000000002', 'Beta')
function setup(
  options: {
    shared?: boolean
    readOnly?: boolean
    missing?: boolean
    language?: 'en' | 'ru'
    ready?: boolean
    proof?: boolean
    outside?: boolean
  } = {},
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
  const call = vi.fn(async (method: { name: string }, _params: unknown) => {
    if (method.name !== getReviewAvailability.name) throw Error('Unexpected usage navigation RPC')
    return { configured: false }
  })
  const openPanel = vi.fn()
  workbench.current = { api: { openPanel }, navigationReady: options.ready ?? true }
  const session = { ...base.session, rpc: { call } } as unknown as ClientSession
  const broker = createReviewHandoff(alpha.id, session)
  let popped = options.outside ?? false,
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
          <ReviewHandoffContext value={broker}>
            <UsageLimits
              key={instance}
              host={{
                windowLocation: location,
                ...(options.proof !== false && { panelVisibility: visibility }),
              }}
            />
          </ReviewHandoffContext>
        </WorkbenchProjectContext>
      </ProjectSwitchContext>
    </AppProviders>
  )
  const view = render(tree())
  return {
    ...base,
    ...view,
    call,
    manual: () => call.mock.calls.filter(([method]) => method.name !== getReviewAvailability.name),
    openPanel,
    show,
    move,
    visibility,
    setRoute(value: boolean) {
      routeAllowed = value
    },
    choose(value: string, beforeRender: () => void) {
      // The real controller retires its route and projectChoice retires the handoff
      // synchronously before changing the rendered project.
      routeAllowed = false
      projectChoice(broker, (id) => {
        beforeRender()
        scope = id
        view.rerender(tree())
      })(value)
    },
    remount() {
      instance++
      view.rerender(tree())
    },
    user: userEvent.setup(),
  }
}
const review = () => screen.getByRole('button', { name: 'Open Review chat' })
const coding = () => screen.getByRole('button', { name: 'Open local file' })
test('opens the existing measured usage tools without requesting tokens or starting a task', async () => {
  const h = setup()
  expect(h.manual()).toEqual([])
  await h.user.click(review())
  await h.user.click(coding())
  expect(h.openPanel.mock.calls).toEqual([['agent'], ['local-file']])
  expect(h.manual()).toEqual([])
  expect(h.dispatch).not.toHaveBeenCalled()
})
test.each([
  { shared: true },
  { missing: true },
  { ready: false },
  { proof: false },
  { outside: true },
])('unavailable workbench cannot open measured usage navigation', async (options) => {
  const h = setup(options)
  expect(review()).toHaveProperty('disabled', true)
  expect(coding()).toHaveProperty('disabled', true)
  fireEvent.click(review())
  expect(h.openPanel).not.toHaveBeenCalled()
  expect(h.manual()).toEqual([])
})
test.each(['visibility', 'dock', 'page', 'connection', 'project', 'route'] as const)(
  'stale usage navigation cannot open a panel after %s',
  async (event) => {
    const h = setup(),
      old = review(),
      connection = h.connection.getState()
    act(() => {
      if (event === 'visibility') {
        h.show(false)
        h.show(true)
      } else if (event === 'dock') {
        h.move(true)
        h.move(false)
      } else if (event === 'page') {
        window.dispatchEvent(new Event('pagehide'))
        window.dispatchEvent(new Event('pageshow'))
      } else if (event === 'connection') {
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(connection, true)
      } else if (event === 'project') {
        h.choose(beta.id, () => {
          expect(old.isConnected).toBe(true)
          old.click()
        })
      } else h.setRoute(false)
      old.click()
    })
    expect(h.openPanel).not.toHaveBeenCalled()
    expect(h.manual()).toEqual([])
    if (event === 'visibility' || event === 'dock' || event === 'page' || event === 'connection') {
      expect(review()).not.toBe(old)
      await h.user.click(review())
      expect(h.openPanel).toHaveBeenCalledExactlyOnceWith('agent')
    }
  },
)
test('Russian usage labels and navigation use the same app caps', async () => {
  const h = setup({ language: 'ru' })
  const strings = resources.ru.translation.panel.settings.usageLimits
  expect(screen.getByRole('region', { name: strings.title })).toBeTruthy()
  await h.user.click(screen.getByRole('button', { name: strings.openChat }))
  expect(h.openPanel).toHaveBeenCalledExactlyOnceWith('agent')
  expect(h.manual()).toEqual([])
})

test('visibility and docking retire navigation availability until the visible main panel returns', async () => {
  const h = setup()
  expect(review()).toHaveProperty('disabled', false)
  act(() => h.show(false))
  expect(review()).toHaveProperty('disabled', true)
  expect(coding()).toHaveProperty('disabled', true)
  act(() => h.show(true))
  expect(review()).toHaveProperty('disabled', false)
  act(() => h.move(true))
  expect(review()).toHaveProperty('disabled', true)
  act(() => h.move(false))
  expect(review()).toHaveProperty('disabled', false)
  expect(h.openPanel).not.toHaveBeenCalled()
  expect(h.manual()).toEqual([])
})
