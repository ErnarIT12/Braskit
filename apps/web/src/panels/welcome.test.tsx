import type { ClientSession, ConnectionState } from '@braskit/client-core'
import { createI18n } from '@braskit/i18n'
import { resolveKeybindings, type KeybindingOverride } from '@braskit/workbench'
import { builtinCommands, builtinKeybindings } from '@braskit/workbench/react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { AppProviders } from '../providers.tsx'
import { addRequests } from './projects/add-request.ts'
import { welcomePanel } from './welcome.tsx'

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

function setup(overrides: KeybindingOverride[] = [], state?: ConnectionState) {
  const openPalette = vi.fn()
  const openPanel = vi.fn()
  workbench.current = {
    api: { openPalette, openPanel },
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
