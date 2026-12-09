import type { StorageRead } from '@braskit/contracts'
import { migrateLayout, sanitizeLayout, type LayoutEnvelope } from '../layout.ts'
import type { PanelRegistry } from '../panels.ts'
import { UserPreset } from '../presets.ts'

export type RestoredLayout =
  | {
      kind: 'layout'
      layout: LayoutEnvelope
      unavailable: ReturnType<typeof sanitizeLayout>['unavailable']
    }
  | {
      kind: 'default'
      reason:
        | 'missing'
        | 'corrupt'
        | 'not_an_object'
        | 'newer_version'
        | 'invalid'
        | 'migration_failed'
    }

/** Turns what the storage returned into a layout to load, or says why the default is needed. */
export function restoreLayout(read: StorageRead, registry: PanelRegistry): RestoredLayout {
  if (read.kind !== 'value') return { kind: 'default', reason: read.kind }
  const migrated = migrateLayout(read.value)
  if (!migrated.ok) return { kind: 'default', reason: migrated.reason }
  const { layout, unavailable } = sanitizeLayout(migrated.layout, registry)
  return { kind: 'layout', layout, unavailable }
}

/**
 * Keeps every preset that is valid. `failed` is set when anything was lost: the caller then
 * keeps a copy of what was read before it writes presets again.
 */
export function restorePresets(read: StorageRead): { presets: UserPreset[]; failed: boolean } {
  if (read.kind === 'missing') return { presets: [], failed: false }
  if (read.kind === 'corrupt' || !Array.isArray(read.value)) return { presets: [], failed: true }
  const presets = read.value.flatMap((item: unknown) => {
    const parsed = UserPreset.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
  return { presets, failed: presets.length !== read.value.length }
}
