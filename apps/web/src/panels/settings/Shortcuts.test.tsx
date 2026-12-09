import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { renderSettings, workbench } from './render.tsx'

// The context that the workbench gives its panels; the panel only reads it.
vi.mock('@braskit/workbench/react', async (importActual) => ({
  ...(await importActual<typeof import('@braskit/workbench/react')>()),
  useWorkbench: () => workbench.current,
}))

// Stands in for the shortcuts of the workbench, which listens on the document in the capture phase.
const workbenchListener = vi.fn()

beforeEach(() => document.addEventListener('keydown', workbenchListener, true))

afterEach(() => {
  cleanup()
  document.removeEventListener('keydown', workbenchListener, true)
  workbenchListener.mockClear()
})

const row = (command: string) =>
  document.querySelector<HTMLElement>(`[data-testid="shortcut-row"][data-command="${command}"]`)!
const change = (command: string) => within(row(command)).getByRole('button', { name: /^Change/ })
const overrides = (settings: ReturnType<typeof renderSettings>['settings']) =>
  settings.getState().keybindings
/** What the section announces: the live region inside the area of the shortcuts. */
const status = () =>
  within(screen.getByRole('region', { name: 'Keyboard shortcuts' })).getByRole('status').textContent
const PALETTE = 'workbench.palette'
const RESET = 'workbench.resetLayout'

test('is a table of commands and shortcuts with headers', () => {
  renderSettings()
  const table = screen.getByRole('table', { name: 'Keyboard shortcuts' })
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual(['Command', 'Shortcut', 'Actions'])
  const palette = within(row(PALETTE))
  expect(palette.getByRole('rowheader').textContent).toBe('Open command palette')
  expect(palette.getByText('Ctrl+K')).toBeTruthy()
  expect(palette.getByText('Ctrl+Shift+P')).toBeTruthy()
  expect(within(row(RESET)).getByText('No shortcut')).toBeTruthy()
})

test('records the next key press as the shortcut of the command', async () => {
  const { settings, written } = renderSettings()
  await userEvent.click(change(RESET))
  expect(status()).toContain('Press the new shortcut')
  await userEvent.keyboard('{Control>}{Shift>}L{/Shift}{/Control}')

  expect(overrides(settings)).toEqual([{ command: RESET, key: 'Ctrl+Shift+L' }])
  expect(written).toHaveBeenCalled()
  expect(within(row(RESET)).getByText('Ctrl+Shift+L')).toBeTruthy()
  expect(status()).toContain('Ctrl+Shift+L')
  // It is over: the next press is nobody's business here.
  workbenchListener.mockClear()
  await userEvent.keyboard('{Control>}M{/Control}')
  expect(overrides(settings)).toHaveLength(1)
  expect(workbenchListener).toHaveBeenCalled()
})

test('a shortcut of the workbench is recorded, not run, while recording', async () => {
  const { settings } = renderSettings()
  await userEvent.click(change(RESET))
  workbenchListener.mockClear()
  fireEvent.keyDown(change(RESET), { key: 'k', code: 'KeyK', ctrlKey: true })
  expect(workbenchListener).not.toHaveBeenCalled()
  expect(overrides(settings)).toEqual([{ command: RESET, key: 'Ctrl+K' }])
})

test('the physical key counts, so a Russian layout records the same shortcut', async () => {
  const { settings } = renderSettings()
  await userEvent.click(change(RESET))
  fireEvent.keyDown(change(RESET), { key: '\u043b', code: 'KeyK', ctrlKey: true, shiftKey: true })
  expect(overrides(settings)).toEqual([{ command: RESET, key: 'Ctrl+Shift+K' }])
})

test('Escape cancels the recording and nothing else sees it', async () => {
  const { settings, written } = renderSettings()
  await userEvent.click(change(RESET))
  workbenchListener.mockClear()
  await userEvent.keyboard('{Escape}')
  expect(workbenchListener).not.toHaveBeenCalled()
  expect(overrides(settings)).toEqual([])
  expect(written).not.toHaveBeenCalled()
  expect(status()).toBe('')
  // Not recording any more.
  fireEvent.keyDown(document.body, { key: 'k', code: 'KeyK', ctrlKey: true })
  expect(workbenchListener).toHaveBeenCalled()
  expect(overrides(settings)).toEqual([])
})

test.each([
  ['a modifier alone', { key: 'Control', code: 'ControlLeft', ctrlKey: true }],
  ['AltGr', { key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, modifierAltGraph: true }],
  ['a key of an input method', { key: 'Process', code: 'KeyK', isComposing: true }],
])('%s is not a shortcut, and the recording goes on', async (_label, init) => {
  const { settings } = renderSettings()
  await userEvent.click(change(RESET))
  fireEvent.keyDown(change(RESET), init)
  expect(overrides(settings)).toEqual([])
  expect(status()).toContain('Press the new shortcut')
  fireEvent.keyDown(change(RESET), { key: 'l', code: 'KeyL', ctrlKey: true })
  expect(overrides(settings)).toEqual([{ command: RESET, key: 'Ctrl+L' }])
})

test('a shortcut that another command has is shown as a conflict at both commands', async () => {
  renderSettings()
  expect(row(PALETTE).dataset.conflict).toBe('false')
  await userEvent.click(change(RESET))
  fireEvent.keyDown(change(RESET), { key: 'p', code: 'KeyP', ctrlKey: true, shiftKey: true })

  const reset = within(row(RESET))
  const palette = within(row(PALETTE))
  expect(row(RESET).dataset.conflict).toBe('true')
  expect(row(PALETTE).dataset.conflict).toBe('true')
  expect(reset.getByText('Also used by: Open command palette')).toBeTruthy()
  expect(palette.getByText('Also used by: Reset layout')).toBeTruthy()
  // Commands that share nothing stay quiet.
  expect(row('workbench.focusNextGroup').dataset.conflict).toBe('false')
})

test('resetting a command brings its own shortcut back and ends the conflict', async () => {
  const { settings } = renderSettings({
    initial: { keybindings: [{ command: RESET, key: 'Ctrl+Shift+P' }] },
  })
  expect(row(PALETTE).dataset.conflict).toBe('true')
  await userEvent.click(within(row(RESET)).getByRole('button', { name: /^Reset/ }))
  expect(overrides(settings)).toEqual([])
  expect(row(PALETTE).dataset.conflict).toBe('false')
  expect(within(row(RESET)).getByText('No shortcut')).toBeTruthy()
})

test('only a command with a shortcut of the user has a reset button', () => {
  renderSettings({ initial: { keybindings: [{ command: RESET, key: 'Ctrl+Shift+L' }] } })
  expect(within(row(RESET)).getByRole('button', { name: /^Reset/ })).toBeTruthy()
  expect(within(row(PALETTE)).queryByRole('button', { name: /^Reset/ })).toBeNull()
})

test('reset all clears every shortcut of the user', async () => {
  const { settings } = renderSettings({
    initial: {
      keybindings: [
        { command: RESET, key: 'Ctrl+Shift+L' },
        { command: PALETTE, key: null },
      ],
    },
  })
  await userEvent.click(screen.getByRole('button', { name: 'Reset all' }))
  expect(overrides(settings)).toEqual([])
  expect(within(row(PALETTE)).getByText('Ctrl+K')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Reset all' }) as HTMLButtonElement).disabled).toBe(
    true,
  )
})

test('recording a second time replaces the first shortcut of the user', async () => {
  const { settings } = renderSettings()
  for (const key of ['l', 'm']) {
    await userEvent.click(change(RESET))
    fireEvent.keyDown(change(RESET), { key, code: `Key${key.toUpperCase()}`, ctrlKey: true })
  }
  expect(overrides(settings)).toEqual([{ command: RESET, key: 'Ctrl+M' }])
})

test('starting on another command moves the recording there', async () => {
  const { settings } = renderSettings()
  await userEvent.click(change(RESET))
  await userEvent.click(change(PALETTE))
  fireEvent.keyDown(change(PALETTE), { key: 'l', code: 'KeyL', ctrlKey: true })
  expect(overrides(settings)).toEqual([{ command: PALETTE, key: 'Ctrl+L' }])
})

test('a recording that is left unfinished stops listening', async () => {
  const { unmount } = renderSettings()
  await userEvent.click(change(RESET))
  unmount()
  workbenchListener.mockClear()
  act(() => {
    fireEvent.keyDown(document.body, { key: 'k', code: 'KeyK', ctrlKey: true })
  })
  expect(workbenchListener).toHaveBeenCalledTimes(1)
})
