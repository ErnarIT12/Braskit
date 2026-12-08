import type { TFunction } from '@braskit/i18n'
export interface CommandServices {}
export interface WorkbenchApi {
  openPanel(type: string, params?: unknown): void
  applyPreset(id: string): void
  resetLayout(): void
  openPalette(): void
  applyPresetAt(index: number): void
  openSavePresetDialog(): void
  saveLayoutAsPreset(name: string): void
  focusGroup(direction: 'next' | 'previous'): void
  popoutActiveGroup(): void
}
export type CommandContext = { workbench: WorkbenchApi; t: TFunction; services: CommandServices }
export type CommandDef = {
  id: string
  title(t: TFunction): string
  category?(t: TFunction): string
  run(ctx: CommandContext): void | Promise<void>
  when?(ctx: CommandContext): boolean
}

export function defineCommand(def: CommandDef): CommandDef {
  return def
}

export function createCommandRegistry(defs: readonly CommandDef[]): {
  get(id: string): CommandDef | undefined
  list(): readonly CommandDef[]
  /** Resolves to false when there is no such command or it is unavailable. */
  run(id: string, ctx: CommandContext): Promise<boolean>
} {
  const commands = new Map<string, CommandDef>()
  for (const def of defs) {
    if (commands.has(def.id)) throw new Error('Duplicate command id: ' + def.id)
    commands.set(def.id, def)
  }
  return {
    get: (id) => commands.get(id),
    list: () => [...commands.values()],
    async run(id, ctx) {
      const command = commands.get(id)
      if (!command || command.when?.(ctx) === false) return false
      await command.run(ctx)
      return true
    },
  }
}
