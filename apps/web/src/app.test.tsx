import {
  PROTOCOL_VERSION,
  type BraskitBridge,
  type GitHubBridge,
  type Project,
} from '@braskit/contracts'
import type { ClientSession, CollectionState, ConnectionState } from '@braskit/client-core'
import { createI18n, resources } from '@braskit/i18n'
import { createSettingsStore, parseSettings } from '@braskit/workbench'
import type { WorkbenchNotice } from '@braskit/workbench/react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { App } from './App.tsx'
import { project } from './panels/projects/fake-session.ts'
import { folderBridge } from './panels/projects/render.tsx'

// The real workbench needs a laid out dockview; here it only has to hold its children.
const shown: {
  onNotice?: (notice: WorkbenchNotice) => void
  openPanel: ReturnType<typeof vi.fn>
  navigationReady: boolean
} = { openPanel: vi.fn(), navigationReady: true }
vi.mock('@braskit/workbench/react', () => ({
  Workbench: (props: {
    header?: ReactNode
    children?: ReactNode
    onNotice?: (notice: WorkbenchNotice) => void
  }) => {
    if (props.onNotice) shown.onNotice = props.onNotice
    return (
      <div data-testid="workbench">
        {props.header}
        {props.children}
      </div>
    )
  },
  useWorkbench: () => ({
    api: { openPanel: shown.openPanel },
    navigationReady: shown.navigationReady,
  }),
}))

afterEach(() => {
  cleanup()
  shown.openPanel.mockReset()
  shown.navigationReady = true
})

function setup(
  initial: ConnectionState,
  startNotices: Parameters<typeof App>[0]['notices'] = [],
  desktop: boolean | BraskitBridge = false,
  language: 'en' | 'ru' = 'en',
) {
  const connection = createStore<ConnectionState>(() => initial)
  const reconnectNow = vi.fn()
  const projects = createStore<CollectionState<Project>>(() => ({
    status: 'ready',
    ids: [],
    byId: {},
    seq: 0,
  }))
  const session = {
    connection,
    reconnectNow,
    collection: () => projects,
  } as unknown as ClientSession
  render(
    <App
      session={session}
      bridge={desktop === true ? ({} as BraskitBridge) : desktop || undefined}
      storage={{ get: async () => ({ kind: 'missing' }), set: async () => {} }}
      settings={createSettingsStore(parseSettings(undefined), { schedule() {} })}
      i18n={createI18n(language)}
      platform="windows"
      notices={startNotices}
      dispose={() => {}}
    />,
  )
  return { connection, reconnectNow, projects }
}

test('shows the workbench with the status bar while connecting and when open', () => {
  const { connection } = setup({ status: 'connecting', attempt: 1 })
  expect(screen.getByTestId('workbench')).toBeTruthy()
  expect(screen.getByTestId('connection-status').dataset.status).toBe('connecting')
  act(() =>
    connection.setState(
      {
        status: 'open',
        server: { name: 'braskit-server', version: '1.0.0' },
        protocol: PROTOCOL_VERSION,
        session: { id: 's', scopes: [] },
      },
      true,
    ),
  )
  expect(screen.getByTestId('workbench')).toBeTruthy()
  expect(screen.getByTestId('connection-status').dataset.status).toBe('open')
})

test('workbench tools reach real panel types without relying on the Welcome tab', async () => {
  setup({ status: 'connecting', attempt: 1 })
  const nav = within(screen.getByRole('navigation', { name: 'Workbench tools' }))
  const user = userEvent.setup()
  const home = nav.getByRole('button', { name: 'Home', exact: true })
  await user.tab()
  expect(document.activeElement).toBe(home)
  await user.keyboard('{Enter}')
  await user.click(nav.getByRole('button', { name: 'Projects' }))
  await user.click(nav.getByRole('button', { name: 'Review chat' }))
  await user.click(nav.getByRole('button', { name: 'Runs' }))
  await user.click(nav.getByRole('button', { name: 'Worktrees' }))
  await user.click(nav.getByRole('button', { name: 'Local file' }))
  await user.click(nav.getByRole('button', { name: 'Sketch board' }))
  await user.click(nav.getByRole('button', { name: 'Settings' }))
  expect(nav.getAllByRole('button')).toHaveLength(8)
  expect(shown.openPanel.mock.calls).toEqual([
    ['welcome'],
    ['projects'],
    ['agent'],
    ['runs'],
    ['worktrees'],
    ['local-file'],
    ['sketch'],
    ['settings'],
  ])
})

test('toolbar navigation is unavailable before the current layout restores', async () => {
  shown.navigationReady = false
  setup({ status: 'connecting', attempt: 1 })
  const tools = within(screen.getByRole('navigation', { name: 'Workbench tools' }))
  for (const button of tools.getAllByRole('button')) {
    expect(button).toHaveProperty('disabled', true)
    await userEvent.click(button)
  }
  expect(shown.openPanel).not.toHaveBeenCalled()
})

test('workbench tools have Russian names without fallback to English', async () => {
  setup({ status: 'connecting', attempt: 1 }, [], false, 'ru')
  const { shell, panel } = resources.ru.translation
  const nav = within(screen.getByRole('navigation', { name: shell.navigation.label }))
  expect(nav.getAllByRole('button').map((button) => button.textContent)).toEqual([
    shell.navigation.home,
    panel.projects.title,
    shell.navigation.review,
    panel.runs.title,
    panel.worktrees.title,
    panel.localFile.title,
    panel.sketch.title,
    panel.settings.title,
  ])
  expect(shell.navigation.home).toMatch(/\p{Script=Cyrillic}/u)
  expect(shell.navigation.review).toMatch(/\p{Script=Cyrillic}/u)
  expect(screen.queryByRole('navigation', { name: 'Workbench tools' })).toBeNull()
  expect(panel.localFile.title).toMatch(/\p{Script=Cyrillic}/u)
  expect(nav.queryByRole('button', { name: 'Local file' })).toBeNull()
  await userEvent.click(nav.getByRole('button', { name: panel.localFile.title }))
  expect(shown.openPanel).toHaveBeenCalledExactlyOnceWith('local-file')
})

test('clicking the status opens the server panel', async () => {
  setup({ status: 'connecting', attempt: 1 })
  await userEvent.click(screen.getByTestId('connection-status'))
  expect(shown.openPanel).toHaveBeenCalledExactlyOnceWith('server')
})

test('the Review status shortcut asks the workbench to focus Settings, not create a review', async () => {
  setup({ status: 'connecting', attempt: 1 })
  const footer = within(screen.getByRole('contentinfo', { name: 'Workbench status' }))
  await userEvent.click(footer.getByRole('button', { name: /Open connection settings/ }))
  expect(shown.openPanel).toHaveBeenCalledExactlyOnceWith('settings')
})

test('an unauthorized client sees the hint instead of the workbench and can retry', async () => {
  const { connection, reconnectNow } = setup({
    status: 'unauthorized',
    message: 'Authorization failed',
  })
  expect(screen.queryByTestId('workbench')).toBeNull()
  expect(screen.getByTestId('connection-blocked').dataset.reason).toBe('unauthorized')
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(screen.getByRole('heading', { name: 'Access denied' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(reconnectNow).toHaveBeenCalledTimes(1)

  act(() => connection.setState({ status: 'connecting', attempt: 1 }, true))
  expect(screen.getByTestId('workbench')).toBeTruthy()
  expect(screen.queryByTestId('connection-blocked')).toBeNull()
})

test('an incompatible server is reported with the protocol versions it supports', () => {
  setup({ status: 'incompatible', message: 'Unsupported protocol', supported: [3, 4] })
  expect(screen.queryByTestId('workbench')).toBeNull()
  const blocked = screen.getByTestId('connection-blocked')
  expect(blocked.dataset.reason).toBe('incompatible')
  expect(blocked.textContent).toContain('3, 4')
})

test('notices from the start and from the workbench are shown until dismissed', async () => {
  setup({ status: 'connecting', attempt: 1 }, [
    { kind: 'settings_restore_failed', detail: 'corrupt' },
  ])
  expect(screen.getAllByTestId('notice').map((notice) => notice.dataset.kind)).toEqual([
    'settings_restore_failed',
  ])
  act(() => shown.onNotice?.({ kind: 'layout_restore_failed', detail: 'corrupt' }))
  expect(screen.getAllByTestId('notice').map((notice) => notice.dataset.kind)).toEqual([
    'settings_restore_failed',
    'layout_restore_failed',
  ])
  await userEvent.click(screen.getAllByRole('button', { name: 'Dismiss' })[0]!)
  expect(screen.getAllByTestId('notice').map((notice) => notice.dataset.kind)).toEqual([
    'layout_restore_failed',
  ])
})

test('a removed project falls back to shared and cancellation does not silently reselect it', async () => {
  const { connection, projects } = setup({ status: 'connecting', attempt: 1 }, [], true)
  const id = '00000000-0000-4000-8000-000000000001'
  const registered = project(id, 'Alpha')
  const add = () => projects.setState({ ids: [id], byId: { [id]: registered } })
  act(add)
  const pick = screen.getByRole('combobox', { name: 'Workbench project' }) as HTMLSelectElement
  expect(pick.value).toBe('')
  expect(pick.disabled).toBe(true)
  await userEvent.selectOptions(pick, id)
  expect(pick.value).toBe('')
  act(() =>
    connection.setState(
      {
        status: 'open',
        server: { name: 'braskit-server', version: '1.0.0' },
        protocol: PROTOCOL_VERSION,
        session: { id: 's', scopes: ['read'] },
      },
      true,
    ),
  )
  expect(pick.disabled).toBe(false)
  await userEvent.selectOptions(pick, id)
  expect(pick.value).toBe(id)
  act(() => projects.setState({ ids: [], byId: {} }))
  expect(pick.value).toBe('')
  act(add)
  expect(pick.value).toBe('')
  await userEvent.selectOptions(pick, id)
  expect(pick.value).toBe(id)
})

test('opens the GitHub dock panel only when the desktop bridge supports it', async () => {
  const readPage = vi.fn<GitHubBridge['readPage']>()
  const cancel = vi.fn<GitHubBridge['cancel']>()
  const clear = vi.fn<GitHubBridge['clear']>()
  const bridge: BraskitBridge = {
    ...folderBridge(async () => null),
    github: { readPage, cancel, clear },
  }
  setup({ status: 'connecting', attempt: 1 }, [], bridge)
  const tools = within(screen.getByRole('navigation', { name: 'Workbench tools' }))
  await userEvent.click(tools.getByRole('button', { name: 'GitHub' }))
  expect(shown.openPanel).toHaveBeenCalledExactlyOnceWith('github')
  expect(readPage).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()
})
