// @vitest-environment jsdom
import { createI18n } from '@braskit/i18n'
import { act, cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useEffect, type ReactElement } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { defineCommand } from '../commands.ts'
import { createPanelRegistry, definePanel } from '../panels.ts'
import { createSettingsStore, parseSettings } from '../settings.ts'
import type { BuiltinPreset } from '../presets.ts'
import { createMemoryStorage, mounted, useFakeTimersForUi } from '../../test/fake-dockview.ts'
import { useWorkbench, Workbench, type WorkbenchContextValue } from './Workbench.tsx'

vi.mock('dockview-react', async () => ({
  DockviewReact: (await import('../../test/fake-dockview.ts')).FakeDockviewReact,
}))

let captured: WorkbenchContextValue | undefined
const welcome = definePanel({
  type: 'welcome',
  title: () => 'Welcome',
  icon: () => null,
  params: z.object({}),
  keybindings: [{ command: 'welcome.hello', key: 'Mod+J' }],
  commands: [defineCommand({ id: 'welcome.hello', title: () => 'Hello', run() {} })],
  component() {
    const workbench = useWorkbench()
    useEffect(() => {
      captured = workbench
    })
    return <p>welcome</p>
  },
})
const server = definePanel({
  type: 'server',
  title: () => 'Server',
  icon: () => null,
  params: z.object({}),
  component: () => <p>server</p>,
})
const presets: BuiltinPreset[] = [
  {
    id: 'standard',
    title: () => 'Standard',
    build(builder) {
      const first = builder.addPanel({ type: 'welcome' })
      builder.addPanel({ type: 'server', position: { referencePanel: first, direction: 'below' } })
    },
  },
  {
    id: 'focus',
    title: () => 'Focus',
    build: (builder) => void builder.addPanel({ type: 'welcome' }),
  },
]

function mountWorkbench(overrides: Partial<Parameters<typeof Workbench>[0]> = {}) {
  const storage = createMemoryStorage()
  const settings = createSettingsStore(parseSettings(undefined), { schedule() {} })
  const element: ReactElement = (
    <I18nextProvider i18n={createI18n('en')}>
      <button>outside</button>
      <Workbench
        registry={createPanelRegistry([welcome, server])}
        commands={[defineCommand({ id: 'app.hello', title: () => 'App', run() {} })]}
        keybindings={[{ command: 'app.hello', key: 'Mod+L' }]}
        presets={presets}
        defaultPresetId="standard"
        storage={storage}
        settings={settings}
        services={{}}
        platform="windows"
        timers={{ setTimeout, clearTimeout: (handle) => clearTimeout(handle as never) }}
        {...overrides}
      />
    </I18nextProvider>
  )
  return { ...render(element), storage, settings }
}

let restoreTimers: () => void
beforeEach(() => {
  restoreTimers = useFakeTimersForUi()
  mounted.length = 0
  captured = undefined
})
afterEach(async () => {
  cleanup()
  await act(() => vi.runAllTimersAsync())
  expect(vi.getTimerCount()).toBe(0)
  restoreTimers()
})

test('panels read commands, shortcuts and presets from the workbench context', async () => {
  mountWorkbench()
  await act(() => vi.advanceTimersByTimeAsync(0))

  expect(screen.getByText('welcome')).toBeTruthy()
  expect(captured?.commands.map((command) => command.id)).toEqual(
    expect.arrayContaining(['workbench.palette', 'app.hello', 'welcome.hello']),
  )
  const bound = captured?.keybindings.bindings.map((binding) => binding.command) ?? []
  expect(bound).toEqual(expect.arrayContaining(['workbench.palette', 'app.hello', 'welcome.hello']))
  expect(captured?.presets.builtin.map((preset) => preset.id)).toEqual(['standard', 'focus'])
  expect(captured?.presets.user).toEqual([])
  expect(captured?.platform).toBe('windows')
})

test('using the context outside a workbench is an error', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  function Probe() {
    useWorkbench()
    return null
  }
  expect(() => render(<Probe />)).toThrow('useWorkbench must be used inside a Workbench')
  log.mockRestore()
})

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
const settle = () => act(() => vi.advanceTimersByTimeAsync(0))

test('the save dialog stores the layout under the given name and returns focus where it was', async () => {
  const { storage } = mountWorkbench()
  await settle()
  const outside = screen.getByRole('button', { name: 'outside' })
  outside.focus()

  await act(async () => captured?.api.openSavePresetDialog())
  const input = screen.getByRole('textbox', { name: 'Preset name' })
  expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true)
  const actor = user()
  await actor.type(input, 'My layout{Enter}')
  await settle()

  expect(captured?.presets.user.map((preset) => preset.name)).toEqual(['My layout'])
  expect(storage.read('presets')).toHaveLength(1)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(outside)
})

test('Escape closes the save dialog without saving and focus goes back', async () => {
  mountWorkbench()
  await settle()
  const outside = screen.getByRole('button', { name: 'outside' })
  outside.focus()

  await act(async () => captured?.api.openSavePresetDialog())
  await user().keyboard('{Escape}')
  await settle()

  expect(screen.queryByRole('dialog')).toBeNull()
  expect(captured?.presets.user).toEqual([])
  expect(document.activeElement).toBe(outside)
})

const panelIds = () => mounted[0]?.panels.map((panel) => panel.id)
const keydown = (init: KeyboardEventInit) =>
  new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })

test('Ctrl+Alt+2 applies the second preset unless focus is in a text field', async () => {
  mountWorkbench()
  await settle()
  expect(panelIds()).toEqual(['welcome', 'server'])
  const outside = screen.getByRole('button', { name: 'outside' })

  const chord = { key: '2', code: 'Digit2', ctrlKey: true, altKey: true }
  const field = document.body.appendChild(document.createElement('input'))
  field.dispatchEvent(keydown(chord))
  expect(panelIds()).toEqual(['welcome', 'server'])
  field.remove()

  outside.dispatchEvent(keydown(chord))
  expect(panelIds()).toEqual(['welcome'])
})

test('a shortcut pressed in a popout window runs the command and stops after it closes', async () => {
  mountWorkbench()
  await settle()
  const dockview = mounted[0]
  const popoutDocument = document.implementation.createHTMLDocument('popout')
  const chord = { key: '2', code: 'Digit2', ctrlKey: true, altKey: true }

  let popout!: ReturnType<NonNullable<typeof dockview>['openPopout']>
  await act(async () => {
    popout = dockview?.openPopout(popoutDocument) as typeof popout
  })
  popoutDocument.body.dispatchEvent(keydown(chord))
  expect(panelIds()).toEqual(['welcome'])

  await act(async () => dockview?.closePopout(popout))
  captured?.api.applyPreset('standard')
  popoutDocument.body.dispatchEvent(keydown(chord))
  expect(panelIds()).toEqual(['welcome', 'server'])
})
