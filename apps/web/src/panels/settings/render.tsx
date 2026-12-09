import type { ClientSession, ConnectionState } from '@braskit/client-core'
import { createI18n, type i18n, type Language } from '@braskit/i18n'
import {
  createSettingsStore,
  parseSettings,
  resolveKeybindings,
  type ClientSettings,
  type UserPreset,
} from '@braskit/workbench'
import { applyAppearance, builtinCommands, builtinKeybindings } from '@braskit/workbench/react'
import { render } from '@testing-library/react'
import { useEffect } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { vi } from 'vitest'
import { AppProviders } from '../../providers.tsx'
import { settingsPanel } from './index.ts'

/** What the panel reads from the workbench; the workbench itself needs a laid out dockview. */
export const workbench = { current: undefined as unknown }

/** Stands in for the effect with which the workbench applies the settings to the document. */
function Appearance(props: { settings: ReturnType<typeof createSettingsStore>; i18n: i18n }) {
  const { theme, density } = useStore(props.settings)
  useEffect(() => {
    const language = props.i18n.language === 'ru' ? 'ru' : 'en'
    applyAppearance(document, { theme, density }, language, false)
  }, [theme, density, props.i18n.language])
  return null
}

export function renderSettings(
  options: {
    language?: Language
    initial?: Partial<ClientSettings>
    presets?: readonly UserPreset[]
  } = {},
) {
  const written = vi.fn()
  const settings = createSettingsStore(
    { ...parseSettings(undefined), ...options.initial },
    { schedule: written },
  )
  const setUserPresets = vi.fn()
  const i18n = createI18n(options.language ?? 'en')
  const context = {
    api: {},
    platform: 'windows',
    settings,
    commands: builtinCommands,
    defaultKeybindings: builtinKeybindings,
    // Worked out at each read, as the workbench does when the settings change.
    get keybindings() {
      return resolveKeybindings(builtinKeybindings, settings.getState().keybindings, 'windows')
    },
    presets: { builtin: [], user: options.presets ?? [] },
    setUserPresets,
  }
  workbench.current = context
  const connection = createStore<ConnectionState>(() => ({ status: 'connecting', attempt: 1 }))
  const session = { connection } as unknown as ClientSession
  const Panel = settingsPanel.component
  // A new element each time, so that rendering it again reaches the panel.
  const tree = () => (
    <AppProviders i18n={i18n} session={session}>
      <Appearance settings={settings} i18n={i18n} />
      <Panel
        params={{}}
        panelId="settings"
        api={{ setTitle() {}, close() {}, updateParams() {} }}
      />
    </AppProviders>
  )
  const result = render(tree())
  /** The saved layouts change under the panel, as when one is saved from the palette. */
  function changePresets(presets: readonly UserPreset[]) {
    context.presets = { builtin: [], user: presets }
    result.rerender(tree())
  }
  return { ...result, settings, written, i18n, setUserPresets, changePresets }
}
