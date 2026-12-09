// @vitest-environment jsdom
import { createI18n } from '@braskit/i18n'
import { act, cleanup, render, screen } from '@testing-library/react'
import { useEffect, type ReactElement } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { defineCommand } from '../commands.ts'
import { createPanelRegistry, definePanel } from '../panels.ts'
import { createSettingsStore, parseSettings } from '../settings.ts'
import type { BuiltinPreset } from '../presets.ts'
import { createMemoryStorage, mounted } from '../../test/fake-dockview.ts'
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
const presets: BuiltinPreset[] = [
  {
    id: 'standard',
    title: () => 'Standard',
    build: (builder) => void builder.addPanel({ type: 'welcome' }),
  },
]

function mountWorkbench(overrides: Partial<Parameters<typeof Workbench>[0]> = {}) {
  const storage = createMemoryStorage()
  const settings = createSettingsStore(parseSettings(undefined), { schedule() {} })
  const element: ReactElement = (
    <I18nextProvider i18n={createI18n('en')}>
      <Workbench
        registry={createPanelRegistry([welcome])}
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

beforeEach(() => {
  vi.useFakeTimers()
  mounted.length = 0
  captured = undefined
})
afterEach(async () => {
  cleanup()
  await act(() => vi.runAllTimersAsync())
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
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
  expect(captured?.presets.builtin.map((preset) => preset.id)).toEqual(['standard'])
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
