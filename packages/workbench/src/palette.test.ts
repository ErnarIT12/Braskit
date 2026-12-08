import { createI18n } from '@braskit/i18n'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import type { CommandContext, CommandDef, WorkbenchApi } from './commands.ts'
import { resolveKeybindings } from './keybindings.ts'
import { buildPaletteItems, rememberRecent } from './palette.ts'
import { definePanel } from './panels.ts'

const openPanel = vi.fn()
const applyPreset = vi.fn()
const ctx: CommandContext = {
  workbench: { openPanel, applyPreset } as unknown as WorkbenchApi,
  t: createI18n('en').getFixedT('en'),
  services: {},
}
const zoom: CommandDef = { id: 'zoom', title: () => 'Zoom', run: vi.fn() }
const about: CommandDef = {
  id: 'about',
  title: () => 'About',
  category: () => 'Help',
  run: vi.fn(),
}
const hidden: CommandDef = { id: 'hidden', title: () => 'Hidden', run: vi.fn(), when: () => false }
const panel = definePanel({
  type: 'test.panel',
  title: () => 'Notes',
  component: () => null,
  icon: () => null,
  params: z.object({}),
})
const build = (recent: string[] = [], overrides: Partial<Input> = {}) =>
  buildPaletteItems({
    commands: [zoom, about, hidden],
    panels: [panel],
    presets: [{ id: 'focus', title: 'Focus' }],
    recent,
    bindings: [],
    platform: 'windows',
    ctx,
    ...overrides,
  })
type Input = Parameters<typeof buildPaletteItems>[0]

describe('buildPaletteItems', () => {
  test('lists commands by title, then panels, then presets', () => {
    expect(build().map(({ id, kind, title, category }) => ({ id, kind, title, category }))).toEqual(
      [
        { id: 'about', kind: 'command', title: 'About', category: 'Help' },
        { id: 'zoom', kind: 'command', title: 'Zoom', category: undefined },
        { id: 'panel:test.panel', kind: 'panel', title: 'Open: Notes', category: undefined },
        { id: 'preset:focus', kind: 'preset', title: 'Layout: Focus', category: undefined },
      ],
    )
  })

  test('puts recent items first in the order they were used', () => {
    const ids = build(['preset:focus', 'gone', 'hidden', 'zoom']).map((item) => item.id)
    expect(ids).toEqual(['preset:focus', 'zoom', 'about', 'panel:test.panel'])
  })

  test('translates the panel and preset prefixes', () => {
    const russian = { ...ctx, t: createI18n('ru').getFixedT('ru') }
    const titles = build([], { commands: [], ctx: russian }).map((item) => item.title)
    expect(titles).toEqual([
      '\u041e\u0442\u043a\u0440\u044b\u0442\u044c: Notes',
      '\u0420\u0430\u0441\u043a\u043b\u0430\u0434\u043a\u0430: Focus',
    ])
  })

  test('labels a command with its first shortcut', () => {
    const { bindings } = resolveKeybindings(
      [
        { command: 'zoom', key: 'Mod+Shift+Z' },
        { command: 'zoom', key: 'F2' },
      ],
      [],
      'mac',
    )
    const items = build([], { bindings, platform: 'mac' })
    expect(items.find((item) => item.id === 'zoom')?.keybinding).toBe('⌘⇧Z')
    expect(items.find((item) => item.id === 'about')).not.toHaveProperty('keybinding')
  })

  test('runs what each item stands for', () => {
    for (const item of build()) item.run()

    expect(about.run).toHaveBeenCalledWith(ctx)
    expect(zoom.run).toHaveBeenCalledWith(ctx)
    expect(openPanel).toHaveBeenCalledWith('test.panel')
    expect(applyPreset).toHaveBeenCalledWith('focus')
  })
})

describe('rememberRecent', () => {
  test('moves the item to the front without repeating it', () => {
    expect(rememberRecent(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b'])
  })

  test('keeps ten items by default', () => {
    const recent = Array.from({ length: 10 }, (_, index) => String(index))
    expect(rememberRecent(recent, 'new')).toEqual(['new', ...recent.slice(0, 9)])
    expect(rememberRecent(recent, 'new', 2)).toEqual(['new', '0'])
  })
})
