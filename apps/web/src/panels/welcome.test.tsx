import type { ClientSession, ConnectionState } from '@braskit/client-core'
import { getReviewAvailability, type BraskitBridge, type GitHubBridge } from '@braskit/contracts'
import { createI18n, resources } from '@braskit/i18n'
import {
  resolveKeybindings,
  type KeybindingOverride,
  type PanelWindowLocation,
} from '@braskit/workbench'
import { builtinCommands, builtinKeybindings } from '@braskit/workbench/react'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders, useReviewSending, WorkbenchProjectContext } from '../providers.tsx'
import { addRequests } from './projects/add-request.ts'
import { fakeProjectsSession, project } from './projects/fake-session.ts'
import { welcomePanel } from './welcome.tsx'
import { folderBridge } from './projects/render.tsx'

// The context that the workbench gives its panels; the panel only reads it.
const workbench = vi.hoisted(() => ({ current: undefined as unknown }))
vi.mock('@braskit/workbench/react', async (importActual) => ({
  ...(await importActual<typeof import('@braskit/workbench/react')>()),
  useWorkbench: () => workbench.current,
}))

afterEach(() => {
  cleanup()
  addRequests.setState({ pending: false })
})

function setup(overrides: KeybindingOverride[] = [], state?: ConnectionState, ready = true) {
  const openPalette = vi.fn()
  const openPanel = vi.fn()
  workbench.current = {
    api: { openPalette, openPanel },
    navigationReady: ready,
    platform: 'windows',
    commands: builtinCommands,
    keybindings: resolveKeybindings(builtinKeybindings, overrides, 'windows'),
  }
  const connection = createStore<ConnectionState>(
    () => state ?? { status: 'connecting', attempt: 1 },
  )
  const Panel = welcomePanel.component
  render(
    <AppProviders i18n={createI18n('en')} session={{ connection } as unknown as ClientSession}>
      <Panel params={{}} panelId="welcome" api={{ setTitle() {}, close() {}, updateParams() {} }} />
    </AppProviders>,
  )
  return { openPalette, openPanel }
}

const row = (command: string) =>
  document.querySelector<HTMLElement>(`li[data-command="${command}"]`)!

test('shows the name of the application and the state of the connection', () => {
  setup()
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Braskit')
  const status = screen.getByTestId('welcome-connection')
  expect(status.dataset.status).toBe('connecting')
  expect(status.textContent).toBe('Connecting…')
})

test('shows the mark of the application in the heading', () => {
  setup()
  const mark = screen.getByRole('heading', { level: 1 }).querySelector('svg')
  expect(mark?.getAttribute('viewBox')).toBe('0 0 512 512')
  expect(mark?.getAttribute('aria-hidden')).toBe('true')
})

test('lists the main shortcuts from the real bindings', () => {
  setup()
  expect(within(row('workbench.palette')).getByText('Ctrl+K')).toBeTruthy()
  expect(within(row('workbench.palette')).getByText('Ctrl+Shift+P')).toBeTruthy()
  expect(within(row('workbench.focusNextGroup')).getByText('F6')).toBeTruthy()
  expect(within(row('workbench.applyPreset.1')).getByText('Ctrl+Alt+1')).toBeTruthy()
})

test('follows a shortcut that the user changed, and says when there is none', () => {
  setup([
    { command: 'workbench.palette', key: 'Ctrl+Shift+L' },
    { command: 'workbench.focusNextGroup', key: null },
  ])
  const palette = row('workbench.palette')
  expect(within(palette).getByText('Ctrl+Shift+L')).toBeTruthy()
  expect(within(palette).queryByText('Ctrl+K')).toBeNull()
  expect(within(row('workbench.focusNextGroup')).getByText('No shortcut')).toBeTruthy()
})

test('the button opens the command palette', async () => {
  const { openPalette } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Open command palette' }))
  expect(openPalette).toHaveBeenCalledTimes(1)
})

test('the add button opens the projects panel and asks it to start adding', async () => {
  const { openPanel } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Add project…' }))
  expect(openPanel).toHaveBeenCalledExactlyOnceWith('projects')
  expect(addRequests.getState().pending).toBe(true)
})

test('the settings button opens the settings panel', async () => {
  const { openPanel } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Settings' }))
  expect(openPanel).toHaveBeenCalledExactlyOnceWith('settings')
  expect(addRequests.getState().pending).toBe(false)
})

test('the sketch button opens the drawing board', async () => {
  const { openPanel } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Open sketch board' }))
  expect(openPanel).toHaveBeenCalledExactlyOnceWith('sketch')
})

const alpha = '00000000-0000-4000-8000-000000000001'
const beta = '00000000-0000-4000-8000-000000000002'
const docked: PanelWindowLocation = { isPoppedOut: () => false, onChange: () => () => {} }

function PauseFixture() {
  const { control } = useReviewSending()
  return <button onClick={() => control.setPaused(true)}>Pause fixture</button>
}

function scopedSetup(
  options: {
    configured?: boolean
    ready?: boolean
    language?: 'en' | 'ru'
    location?: PanelWindowLocation
    bridge?: BraskitBridge
  } = {},
) {
  const openPanel = vi.fn()
  workbench.current = {
    api: { openPanel },
    navigationReady: options.ready ?? true,
    platform: 'windows',
    commands: builtinCommands,
    keybindings: resolveKeybindings(builtinKeybindings, [], 'windows'),
  }
  const f = fakeProjectsSession([
    project(alpha, 'Alpha workspace', {
      inspection: { status: 'ok', isGitRepo: true, inspectedAt: null },
    }),
    project(beta, 'Beta workspace'),
  ])
  const call = vi.fn(async (_method: unknown, _input: unknown) => ({
    configured: options.configured ?? true,
  }))
  Object.assign(f.session, { rpc: { call } })
  const i18n = createI18n(options.language ?? 'en')
  const Panel = welcomePanel.component
  function tree(scope: string | null) {
    return (
      <AppProviders i18n={i18n} session={f.session} bridge={options.bridge}>
        <WorkbenchProjectContext value={scope}>
          <Panel
            params={{}}
            panelId="welcome"
            api={{
              setTitle() {},
              close() {},
              updateParams() {},
              windowLocation: options.location ?? docked,
            }}
          />
          <PauseFixture />
        </WorkbenchProjectContext>
      </AppProviders>
    )
  }
  const view = render(tree(alpha))
  return { ...f, openPanel, call, select: (scope: string | null) => view.rerender(tree(scope)) }
}

test('a scoped Welcome links existing tools without opening files or submitting a review', async () => {
  const h = scopedSetup()
  expect(screen.getByRole('heading', { level: 1, name: 'Alpha workspace' })).toBeTruthy()
  expect(screen.getByText('Last folder check: Ready')).toBeTruthy()
  expect(screen.getByText('Git repository detected at last check.')).toBeTruthy()
  expect(screen.queryByText(/C:\\work/)).toBeNull()
  await screen.findByText('Server configuration present. Provider access is not verified here.')
  const home = within(screen.getByRole('region', { name: 'Project workspace' }))
  expect(home.queryByRole('button', { name: 'Open GitHub tasks' })).toBeNull()
  for (const label of [
    'Projects',
    'Local file',
    'Open agent',
    'Open runs',
    'Review worktrees',
    'Open sketch board',
    'Open connection settings',
  ])
    await userEvent.click(home.getByRole('button', { name: label }))
  expect(h.openPanel.mock.calls).toEqual([
    ['projects'],
    ['local-file'],
    ['agent'],
    ['runs'],
    ['worktrees'],
    ['sketch'],
    ['settings'],
  ])
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.call).toHaveBeenCalledExactlyOnceWith(getReviewAvailability, {})
})

test('project Home links the real public GitHub task panel only when supported', async () => {
  const readPage = vi.fn<GitHubBridge['readPage']>()
  const cancel = vi.fn<GitHubBridge['cancel']>()
  const clear = vi.fn<GitHubBridge['clear']>()
  const bridge: BraskitBridge = {
    ...folderBridge(async () => null),
    github: { readPage, cancel, clear },
  }
  const h = scopedSetup({ bridge })
  await screen.findByText('Server configuration present. Provider access is not verified here.')
  const home = within(screen.getByRole('region', { name: 'Project workspace' }))
  expect(home.getByRole('heading', { name: 'Plan GitHub tasks' })).toBeTruthy()
  expect(home.getByText(/already-open empty Review draft/)).toBeTruthy()
  await userEvent.click(home.getByRole('button', { name: 'Open GitHub tasks' }))
  h.select(beta)
  expect(home.getByRole('heading', { level: 1, name: 'Beta workspace' })).toBeTruthy()
  await userEvent.click(home.getByRole('button', { name: 'Open GitHub tasks' }))
  expect(h.openPanel.mock.calls).toEqual([['github'], ['github']])
  expect(readPage).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()
  expect(clear).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.call).toHaveBeenCalledExactlyOnceWith(getReviewAvailability, {})
})

test('only the current inspected registration is shown and stale rows are never reported as ready', async () => {
  const h = scopedSetup()
  await screen.findByText('Server configuration present. Provider access is not verified here.')
  h.select(beta)
  expect(screen.getByRole('heading', { level: 1, name: 'Beta workspace' })).toBeTruthy()
  expect(screen.queryByText('Alpha workspace')).toBeNull()
  expect(screen.getByText('No Git repository detected at last check.')).toBeTruthy()
  act(() =>
    h.confirm({
      upsert: [
        project(beta, 'Beta workspace', {
          inspection: { status: 'missing', isGitRepo: true, inspectedAt: null },
        }),
      ],
    }),
  )
  expect(screen.getByText('Last folder check: Folder not found')).toBeTruthy()
  expect(screen.queryByText('Git repository detected at last check.')).toBeNull()
  expect(
    screen.getByText('Review requires a registered project with a successful folder check.'),
  ).toBeTruthy()
  act(() => h.store.setState({ status: 'stale' }))
  expect(screen.getByText('Last folder check: Current registration unavailable')).toBeTruthy()
  expect(screen.queryByText('Beta workspace')).toBeNull()
  act(() => h.store.setState({ status: 'loading' }))
  expect(screen.getByText('Last folder check: Loading projects…')).toBeTruthy()
  act(() => {
    h.store.setState({ status: 'ready' })
    h.confirm({ remove: [beta] })
  })
  expect(screen.getByText('Last folder check: Current registration unavailable')).toBeTruthy()
  h.select(null)
  expect(screen.getByRole('heading', { level: 1, name: 'Braskit' })).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Project workspace' })).toBeNull()
})

test('Review readiness is informational, distinguishes permissions, pause and connection', async () => {
  const h = scopedSetup({ configured: false })
  await screen.findByText('Not configured on this server')
  const current = h.connection.getState()
  if (current.status !== 'open') throw Error('Expected open fixture')
  act(() =>
    h.connection.setState({ ...current, session: { ...current.session, scopes: ['read'] } }, true),
  )
  expect(
    screen.getByText('Read-only connection. New Review submissions are unavailable.'),
  ).toBeTruthy()
  act(() =>
    h.connection.setState({ ...current, session: { ...current.session, scopes: ['write'] } }, true),
  )
  expect(screen.getByText('Review requires permission to read this project.')).toBeTruthy()
  expect(screen.queryByText('Alpha workspace')).toBeNull()
  act(() =>
    h.connection.setState(
      { status: 'reconnecting', attempt: 1, retryAt: 1, reason: 'fixture' },
      true,
    ),
  )
  expect(
    screen.getByText('Review is unavailable while the local server is disconnected.'),
  ).toBeTruthy()
  expect(screen.queryByText('Alpha workspace')).toBeNull()
  act(() => h.connection.setState(current, true))
  await waitFor(() => expect(screen.getByText('Not configured on this server')).toBeTruthy())
  await userEvent.click(screen.getByRole('button', { name: 'Pause fixture' }))
  expect(screen.getByText(/Review sending is paused in this window/)).toBeTruthy()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('detached Home does not promise Review submission and navigation waits for layout restore', async () => {
  const h = scopedSetup({
    ready: false,
    location: { isPoppedOut: () => true, onChange: () => () => {} },
  })
  expect(
    screen.getByText('Open this panel in the main workbench window to send a review.'),
  ).toBeTruthy()
  const home = within(screen.getByRole('region', { name: 'Project workspace' }))
  const buttons = home.getAllByRole('button')
  for (const button of buttons) {
    expect(button).toHaveProperty('disabled', true)
    await userEvent.click(button)
  }
  expect(h.openPanel).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
})

test('Project Home labels are translated to Russian', async () => {
  scopedSetup({ language: 'ru' })
  const { projectHome } = resources.ru.translation.panel
  const home = within(screen.getByRole('region', { name: projectHome.title }))
  expect(home.getByRole('heading', { name: projectHome.editTitle })).toBeTruthy()
  expect(home.getByRole('button', { name: projectHome.openConnections })).toBeTruthy()
  await home.findByText(projectHome.configured)
})

test('Shared Home opens the existing Runs panel only when workbench navigation is ready', async () => {
  const h = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Open runs' }))
  expect(h.openPanel).toHaveBeenCalledExactlyOnceWith('runs')
})
test('Shared Home cannot open Runs before navigation is ready', async () => {
  const h = setup([], undefined, false)
  const launch = screen.getByRole('button', { name: 'Open runs' })
  expect(launch).toHaveProperty('disabled', true)
  await userEvent.click(launch)
  expect(h.openPanel).not.toHaveBeenCalled()
})
test('Shared Home Runs action is localized and does not fetch status', async () => {
  const h = scopedSetup({ language: 'ru' })
  await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1))
  h.select(null)
  await userEvent.click(
    screen.getByRole('button', { name: resources.ru.translation.panel.runs.open }),
  )
  expect(h.openPanel).toHaveBeenCalledExactlyOnceWith('runs')
  expect(h.call).toHaveBeenCalledTimes(1)
})
