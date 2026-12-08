import type { CommandContext, CommandDef } from './commands.ts'
import { formatChord, type Platform, type ResolvedBinding } from './keybindings.ts'
import type { AnyPanelDef } from './panels.ts'

export type PaletteItem = {
  id: string
  kind: 'command' | 'panel' | 'preset'
  title: string
  category?: string
  keybinding?: string
  run(): void
}

/** Recently used items come first, then commands by title, panels and presets. */
export function buildPaletteItems(input: {
  commands: readonly CommandDef[]
  panels: readonly AnyPanelDef[]
  presets: Array<{ id: string; title: string }>
  recent: readonly string[]
  bindings: readonly ResolvedBinding[]
  platform: Platform
  ctx: CommandContext
}): PaletteItem[] {
  const { ctx, platform, bindings } = input
  const commands = input.commands
    .filter((command) => command.when?.(ctx) !== false)
    .map((command) => {
      const item: PaletteItem = {
        id: command.id,
        kind: 'command',
        title: command.title(ctx.t),
        run: () => void command.run(ctx),
      }
      const category = command.category?.(ctx.t)
      if (category !== undefined) item.category = category
      const binding = bindings.find((candidate) => candidate.command === command.id)
      if (binding) item.keybinding = formatChord(binding.chord, platform)
      return item
    })
    .sort((a, b) => a.title.localeCompare(b.title))
  const panels = input.panels.map((panel): PaletteItem => ({
    id: `panel:${panel.type}`,
    kind: 'panel',
    title: ctx.t('workbench.palette.openPanel', { title: panel.title(ctx.t) }),
    run: () => ctx.workbench.openPanel(panel.type),
  }))
  const presets = input.presets.map((preset): PaletteItem => ({
    id: `preset:${preset.id}`,
    kind: 'preset',
    title: ctx.t('workbench.palette.applyPreset', { title: preset.title }),
    run: () => ctx.workbench.applyPreset(preset.id),
  }))

  const items = [...commands, ...panels, ...presets]
  const recent = input.recent.flatMap((id) => items.filter((item) => item.id === id))
  return [...new Set([...recent, ...items])]
}

export function rememberRecent(recent: readonly string[], id: string, limit = 10): string[] {
  return [id, ...recent.filter((other) => other !== id)].slice(0, limit)
}
