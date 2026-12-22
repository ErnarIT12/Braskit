// @vitest-environment jsdom
import type { StorageRead } from '@braskit/contracts'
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
import {
  createMemoryStorage,
  mounted,
  trackListeners,
  useFakeTimersForUi,
} from '../../test/fake-dockview.ts'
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
      <button>elsewhere</button>
      <Workbench
        registry={createPanelRegistry([welcome, server])}
        commands={[
          defineCommand({ id: 'app.hello', title: () => 'App', run() {} }),
          defineCommand({
            id: 'app.move',
            title: () => 'Move focus away',
            run: () => screen.getByRole('button', { name: 'elsewhere' }).focus(),
          }),
        ]}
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
let listeners: ReturnType<typeof trackListeners>
beforeEach(() => {
  listeners = trackListeners([document, window], ['keydown', 'pagehide'])
  restoreTimers = useFakeTimersForUi()
  mounted.length = 0
  captured = undefined
})
afterEach(async () => {
  cleanup()
  await act(() => vi.runAllTimersAsync())
  expect(vi.getTimerCount()).toBe(0)
  expect(listeners.active()).toBe(0)
  listeners.restore()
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

// U+0417, the letter on the P key of a Russian layout; see use-keybindings.test.tsx.
const CYRILLIC_ZE = String.fromCodePoint(0x417)
const panelIds = () => mounted[0]?.panels.map((panel) => panel.id)
const keydown = (init: KeyboardEventInit) =>
  new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })

test('workbench header waits for layout restore, then opens and focuses a single panel', async () => {
  const memory = createMemoryStorage()
  let restore!: (layout: StorageRead) => void
  const delayed = new Promise<StorageRead>((resolve) => {
    restore = resolve
  })
  function Header() {
    const { api } = useWorkbench()
    return <button onClick={() => api.openPanel('server')}>Open server from header</button>
  }

  mountWorkbench({
    defaultPresetId: 'focus',
    header: <Header />,
    storage: { ...memory, get: (key) => (key === 'layout.main' ? delayed : memory.get(key)) },
  })
  await settle()
  expect(screen.queryByRole('button', { name: 'Open server from header' })).toBeNull()
  expect(panelIds()).toEqual([])

  await act(async () => restore({ kind: 'missing' }))
  await settle()
  expect(panelIds()).toEqual(['welcome'])
  const open = screen.getByRole('button', { name: 'Open server from header' })
  await user().click(open)
  expect(panelIds()).toEqual(['welcome', 'server'])
  await user().click(open)
  expect(panelIds()).toEqual(['welcome', 'server'])
  expect(mounted[0]?.focused.at(-1)).toBe('server')
})

test('a disposed workbench restore does not expose the current header early', async () => {
  function setupRead() {
    const memory = createMemoryStorage()
    let restore!: (layout: StorageRead) => void
    const pending = new Promise<StorageRead>((resolve) => {
      restore = resolve
    })
    return {
      storage: { ...memory, get: (key: string) => (key === 'layout.main' ? pending : memory.get(key)) },
      restore,
    }
  }

  const previous = setupRead()
  const first = mountWorkbench({ storage: previous.storage, header: <p>Previous header</p> })
  await settle()
  first.unmount()

  const current = setupRead()
  mountWorkbench({ storage: current.storage, header: <p>Current header</p> })
  await settle()
  await act(async () => previous.restore({ kind: 'missing' }))
  expect(screen.queryByText('Previous header')).toBeNull()
  expect(screen.queryByText('Current header')).toBeNull()
  await act(async () => current.restore({ kind: 'missing' }))
  expect(screen.getByText('Current header')).toBeTruthy()
})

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

const optionIds = () =>
  screen.queryAllByRole('option').map((option) => option.getAttribute('data-value'))

function openWithCtrlK() {
  document.body.dispatchEvent(keydown({ key: 'k', code: 'KeyK', ctrlKey: true }))
}

test('Ctrl+K opens the palette, and so does Ctrl+Shift+P on a Russian layout', async () => {
  mountWorkbench()
  await settle()
  expect(screen.queryByRole('dialog')).toBeNull()

  await act(async () => openWithCtrlK())
  expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy()
  await user().keyboard('{Escape}')
  await settle()
  expect(screen.queryByRole('dialog')).toBeNull()

  await act(async () =>
    screen
      .getByRole('button', { name: 'outside' })
      .dispatchEvent(keydown({ key: CYRILLIC_ZE, code: 'KeyP', ctrlKey: true, shiftKey: true })),
  )
  expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy()
})

test('the palette lists commands, panels and layouts but not itself or the numbered slots', async () => {
  mountWorkbench()
  await settle()
  await act(async () => openWithCtrlK())

  const ids = optionIds()
  expect(ids).toEqual(
    expect.arrayContaining([
      'app.hello',
      'workbench.resetLayout',
      'panel:welcome',
      'panel:server',
      'preset:standard',
      'preset:focus',
    ]),
  )
  expect(ids).not.toContain('workbench.palette')
  expect(ids.some((id) => id?.startsWith('workbench.applyPreset.'))).toBe(false)
  expect(screen.getByText('Open: Welcome')).toBeTruthy()
  expect(screen.getByText('Layout: Focus')).toBeTruthy()
})

test('typing filters the list and Enter runs the first match once the palette is closed', async () => {
  mountWorkbench()
  await settle()
  captured?.api.applyPreset('focus')
  expect(panelIds()).toEqual(['welcome'])
  await act(async () => openWithCtrlK())

  const actor = user()
  await actor.type(screen.getByRole('combobox'), 'reset layout')
  // The search is fuzzy, so other entries may match too; the best match comes first.
  expect(optionIds()[0]).toBe('workbench.resetLayout')
  await actor.keyboard('{Enter}')
  await settle()

  expect(screen.queryByRole('dialog')).toBeNull()
  expect(panelIds()).toEqual(['welcome', 'server'])
})

test('Escape closes the palette and puts focus back where it was', async () => {
  mountWorkbench()
  await settle()
  const outside = screen.getByRole('button', { name: 'outside' })
  outside.focus()
  await act(async () => openWithCtrlK())
  expect(document.activeElement).not.toBe(outside)

  await user().keyboard('{Escape}')
  await settle()
  expect(document.activeElement).toBe(outside)
})

test('the command that ran comes first the next time and is kept in the settings', async () => {
  const { settings } = mountWorkbench()
  await settle()
  await act(async () => openWithCtrlK())
  const actor = user()
  await actor.type(screen.getByRole('combobox'), 'reset layout{Enter}')
  await settle()
  expect(settings.getState().recentCommands).toEqual(['workbench.resetLayout'])

  await act(async () => openWithCtrlK())
  expect(optionIds()[0]).toBe('workbench.resetLayout')
})

test('a layout from the palette is applied after focus has returned', async () => {
  mountWorkbench()
  await settle()
  const outside = screen.getByRole('button', { name: 'outside' })
  outside.focus()
  await act(async () => openWithCtrlK())
  await user().type(screen.getByRole('combobox'), 'Layout: Focus{Enter}')
  await settle()

  expect(panelIds()).toEqual(['welcome'])
  expect(document.activeElement).toBe(outside)
})

test('Ctrl+K while a dialog is open does not open a second one', async () => {
  mountWorkbench()
  await settle()
  await act(async () => captured?.api.openSavePresetDialog())
  await act(async () => openWithCtrlK())
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(screen.getByRole('dialog', { name: 'Save layout as preset' })).toBeTruthy()
})

function stubDarkPreference(initial: boolean) {
  const handlers = new Set<() => void>()
  const state = { dark: initial }
  const original = window.matchMedia
  window.matchMedia = ((media: string) => ({
    get matches() {
      return state.dark
    },
    media,
    addEventListener: (_type: string, handler: () => void) => handlers.add(handler),
    removeEventListener: (_type: string, handler: () => void) => handlers.delete(handler),
  })) as unknown as typeof window.matchMedia
  return {
    subscriptions: () => handlers.size,
    set(dark: boolean) {
      state.dark = dark
      for (const handler of handlers) handler()
    },
    restore: () => void (window.matchMedia = original),
  }
}

test('the theme, density and language reach the main window and every popout, and follow changes', async () => {
  const media = stubDarkPreference(true)
  const { settings, unmount } = mountWorkbench()
  await settle()
  const root = document.documentElement
  expect(root.dataset.theme).toBe('dark')
  expect(root.dataset.density).toBe('comfortable')
  expect(root.lang).toBe('en')

  const dockview = mounted[0]
  const popoutDocument = document.implementation.createHTMLDocument('popout')
  await act(async () => void dockview?.openPopout(popoutDocument))
  expect(popoutDocument.documentElement.dataset.theme).toBe('dark')

  await act(async () => media.set(false))
  expect(root.dataset.theme).toBe('light')
  expect(popoutDocument.documentElement.dataset.theme).toBe('light')

  await act(async () => settings.update({ theme: 'dark', density: 'compact' }))
  expect(root.dataset.theme).toBe('dark')
  expect(popoutDocument.documentElement.dataset.density).toBe('compact')

  unmount()
  expect(media.subscriptions()).toBe(0)
  media.restore()
  delete root.dataset.theme
  delete root.dataset.density
})

test('dockview gets the theme that the stylesheet defines', async () => {
  mountWorkbench()
  await settle()
  expect(screen.getByTestId('fake-dockview').getAttribute('data-theme-class')).toBe(
    'dockview-theme-braskit',
  )
})

test('a layout that cannot be written when the page is hidden is logged, not left unhandled', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { storage } = mountWorkbench()
  await settle()
  storage.failing.add('layout.main')

  // The default layout is still waiting for its delay, so hiding the page writes it at once.
  await act(async () => void window.dispatchEvent(new Event('pagehide')))
  await settle()
  expect(log).toHaveBeenCalledWith('Cannot save the layout', expect.any(Error))
  log.mockRestore()
})

test('a command from the palette that moves focus keeps the last word', async () => {
  mountWorkbench()
  await settle()
  screen.getByRole('button', { name: 'outside' }).focus()
  await act(async () => openWithCtrlK())

  await user().type(screen.getByRole('combobox'), 'Move focus away{Enter}')
  await settle()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'elsewhere' }))
})

test('a palette opened from a popout window gives focus back to it after Escape', async () => {
  mountWorkbench()
  await settle()
  // An iframe stands in for the window: unlike a bare document it can hold focus in jsdom.
  const frame = document.body.appendChild(document.createElement('iframe'))
  const popoutDocument = frame.contentDocument as Document
  const inPopout = popoutDocument.body.appendChild(popoutDocument.createElement('button'))
  await act(async () => void mounted[0]?.openPopout(popoutDocument))
  inPopout.focus()
  expect(popoutDocument.activeElement).toBe(inPopout)

  await act(
    async () =>
      void popoutDocument.body.dispatchEvent(keydown({ key: 'k', code: 'KeyK', ctrlKey: true })),
  )
  expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy()
  await user().keyboard('{Escape}')
  await settle()

  expect(screen.queryByRole('dialog')).toBeNull()
  expect(popoutDocument.activeElement).toBe(inPopout)
  frame.remove()
})

test('children render below the panels, inside the workbench context', async () => {
  function StatusProbe() {
    const { api } = useWorkbench()
    return <button onClick={() => api.openPanel('server')}>probe</button>
  }
  mountWorkbench({ children: <StatusProbe /> })
  await settle()
  const dock = screen.getByTestId('workbench')
  const probe = screen.getByRole('button', { name: 'probe' })
  expect(dock.compareDocumentPosition(probe) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(dock.contains(probe)).toBe(false)

  await user().click(probe)
  await settle()
  expect(screen.getByText('server')).toBeTruthy()
})
