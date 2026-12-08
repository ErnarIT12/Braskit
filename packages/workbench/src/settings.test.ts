import { expect, test, vi } from 'vitest'
import { createSettingsStore, parseSettings, type ClientSettings } from './settings.ts'

const defaults: ClientSettings = {
  theme: 'system',
  density: 'comfortable',
  language: null,
  keybindings: [],
  recentCommands: [],
}

test.each([undefined, null, 'text', 42, [], {}])('falls back to the defaults for %o', (raw) => {
  expect(parseSettings(raw)).toEqual(defaults)
})

test('keeps valid values', () => {
  const settings: ClientSettings = {
    theme: 'dark',
    density: 'compact',
    language: 'ru',
    keybindings: [{ command: 'save', key: null }],
    recentCommands: ['save'],
  }
  expect(parseSettings(settings)).toEqual(settings)
})

test('replaces only the field that is wrong', () => {
  expect(parseSettings({ theme: 'neon', density: 'compact' })).toEqual({
    ...defaults,
    density: 'compact',
  })
  expect(
    parseSettings({
      language: 'de',
      keybindings: [{ command: 'save' }],
      recentCommands: Array.from({ length: 11 }, String),
      theme: 'light',
    }),
  ).toEqual({ ...defaults, theme: 'light' })
})

test('drops unknown keys', () => {
  expect(parseSettings({ ...defaults, telemetry: true })).toStrictEqual(defaults)
})

test('update merges the patch and schedules the whole settings', () => {
  const writer = { schedule: vi.fn() }
  const store = createSettingsStore(defaults, writer)
  expect(writer.schedule).not.toHaveBeenCalled()

  store.update({ theme: 'dark' })

  expect(store.getState()).toEqual({ ...defaults, theme: 'dark' })
  expect(writer.schedule.mock.calls).toEqual([[{ ...defaults, theme: 'dark' }]])
})
