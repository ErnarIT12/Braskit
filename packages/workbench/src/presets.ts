import type { TFunction } from '@braskit/i18n'
import { z } from 'zod'
import { LayoutEnvelope } from './layout.ts'

export type LayoutBuilder = {
  /** Returns the id of the new panel, for use as a reference by later panels. */
  addPanel(input: {
    type: string
    params?: unknown
    position?: {
      referencePanel: string
      direction: 'left' | 'right' | 'above' | 'below' | 'within'
    }
  }): string
}
export type BuiltinPreset = {
  id: string
  title(t: TFunction): string
  build(builder: LayoutBuilder): void
}
export const UserPreset = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(60),
  layout: LayoutEnvelope,
  createdAt: z.iso.datetime(),
})
export type UserPreset = z.infer<typeof UserPreset>

/** Built-in presets keep their order; user presets follow, oldest first. */
export function presetOrder(
  builtins: readonly BuiltinPreset[],
  user: readonly UserPreset[],
): Array<{ kind: 'builtin' | 'user'; id: string }> {
  // Compare instants: as strings, a time with a fraction sorts before the whole second.
  const own = [...user].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  return [
    ...builtins.map(({ id }) => ({ kind: 'builtin' as const, id })),
    ...own.map(({ id }) => ({ kind: 'user' as const, id })),
  ]
}
