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
