import type { TFunction } from '@braskit/i18n'
import type { ComponentType } from 'react'
import type { z } from 'zod'
import type { CommandDef } from './commands.ts'
import type { KeybindingDef } from './keybindings.ts'
export type PanelPlacement = 'left' | 'right' | 'bottom' | 'center'
/** Lets widgets release local resources when their dock crosses a native window boundary. */
export type PanelWindowLocation = {
  isPoppedOut(): boolean
  onChange(listener: (poppedOut: boolean) => void): () => void
}
/** Separate from active focus group: two docked panels can both be visible. */
export type PanelVisibility = {
  isVisible(): boolean
  onChange(listener: (visible: boolean) => void): () => void
}
export type PanelHostApi = {
  setTitle(title: string): void
  close(): void
  updateParams(params: unknown): void
  windowLocation?: PanelWindowLocation
  panelVisibility?: PanelVisibility
}
export type PanelProps<P> = { params: P; panelId: string; api: PanelHostApi }
export type PanelDef<P> = {
  type: string
  title(t: TFunction): string
  icon: ComponentType<{ className?: string }>
  component: ComponentType<PanelProps<P>>
  params: z.ZodType<P>
  multiInstance: boolean
  defaultPlacement: PanelPlacement
  commands: CommandDef[]
  keybindings: KeybindingDef[]
}
export type AnyPanelDef = PanelDef<unknown>
type Defaults = 'multiInstance' | 'defaultPlacement' | 'commands' | 'keybindings'
export function definePanel<P>(
  def: Omit<PanelDef<P>, Defaults> & Partial<Pick<PanelDef<P>, Defaults>>,
): AnyPanelDef {
  return {
    multiInstance: false,
    defaultPlacement: 'center',
    commands: [],
    keybindings: [],
    ...def,
  } as unknown as AnyPanelDef
}
export const PANEL_TYPE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/
type Resolution =
  | { ok: true; def: AnyPanelDef; params: unknown }
  | { ok: false; reason: 'unknown_panel' | 'invalid_params' }
export type PanelRegistry = {
  get(type: string): AnyPanelDef | undefined
  list(): readonly AnyPanelDef[]
  resolve(type: string, params: unknown): Resolution
}
export function createPanelRegistry(defs: readonly AnyPanelDef[]): PanelRegistry {
  const panels = new Map<string, AnyPanelDef>()
  for (const def of defs) {
    if (!PANEL_TYPE.test(def.type) || panels.has(def.type))
      throw new Error('Invalid or duplicate panel type: ' + def.type)
    panels.set(def.type, def)
  }
  return {
    get: (type) => panels.get(type),
    list: () => [...panels.values()],
    resolve(type, params) {
      const def = panels.get(type)
      if (!def) return { ok: false, reason: 'unknown_panel' }
      const result = def.params.safeParse(params)
      return result.success
        ? { ok: true, def, params: result.data }
        : { ok: false, reason: 'invalid_params' }
    },
  }
}
