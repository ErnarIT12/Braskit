import type { SerializedDockview } from 'dockview-react'
import { z } from 'zod'
export const LAYOUT_VERSION = 1
export const UNAVAILABLE_PANEL = 'workbench.unavailable'
const dockview = z.looseObject({
  grid: z.looseObject({
    root: z.looseObject({ type: z.enum(['branch', 'leaf']) }),
    width: z.number(),
    height: z.number(),
    orientation: z.enum(['HORIZONTAL', 'VERTICAL']),
  }),
  panels: z.record(z.string(), z.looseObject({ id: z.string(), contentComponent: z.string() })),
})
export const LayoutEnvelope = z.object({
  version: z.literal(LAYOUT_VERSION),
  preset: z.string().nullable(),
  workspaceId: z.string().min(1),
  dockview: dockview.transform((value) => value as unknown as SerializedDockview),
})
export type LayoutEnvelope = z.infer<typeof LayoutEnvelope>
export type LayoutMigration = {
  from: number
  migrate(raw: Record<string, unknown>): Record<string, unknown>
}
export const LAYOUT_MIGRATIONS: readonly LayoutMigration[] = []
type MigrationResult =
  | { ok: true; layout: LayoutEnvelope; migrated: boolean }
  | { ok: false; reason: 'not_an_object' | 'newer_version' | 'invalid' | 'migration_failed' }
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function migrateLayout(
  raw: unknown,
  migrations: readonly LayoutMigration[] = LAYOUT_MIGRATIONS,
): MigrationResult {
  if (!isRecord(raw)) return { ok: false, reason: 'not_an_object' }
  const version = raw.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0)
    return { ok: false, reason: 'invalid' }
  if (version > LAYOUT_VERSION) return { ok: false, reason: 'newer_version' }
  let current = raw
  for (let from = version; from < LAYOUT_VERSION; from++) {
    const step = migrations.find((m) => m.from === from)
    if (!step) return { ok: false, reason: 'migration_failed' }
    try {
      current = step.migrate(current)
      if (current.version !== from + 1) return { ok: false, reason: 'migration_failed' }
    } catch {
      return { ok: false, reason: 'migration_failed' }
    }
  }
  const result = LayoutEnvelope.safeParse(current)
  return result.success
    ? { ok: true, layout: result.data, migrated: version !== LAYOUT_VERSION }
    : { ok: false, reason: 'invalid' }
}
