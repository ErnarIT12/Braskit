import type { SerializedDockview } from 'dockview-react'
import { z } from 'zod'
import type { PanelRegistry } from './panels.ts'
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
      if (!isRecord(current) || current.version !== from + 1)
        return { ok: false, reason: 'migration_failed' }
    } catch {
      return { ok: false, reason: 'migration_failed' }
    }
  }
  const result = LayoutEnvelope.safeParse(current)
  return result.success
    ? { ok: true, layout: result.data, migrated: version !== LAYOUT_VERSION }
    : { ok: false, reason: 'invalid' }
}

export const UnavailableParams = z.object({
  originalType: z.string(),
  reason: z.enum(['unknown_panel', 'invalid_params']),
  // Optional because JSON drops the key when the panel had no params.
  originalParams: z.unknown().optional(),
})
export type UnavailableParams = z.infer<typeof UnavailableParams>

type SerializedPanel = SerializedDockview['panels'][string]
type UnavailablePanel = { panelId: string; type: string; reason: UnavailableParams['reason'] }

/**
 * Swaps panels that the registry cannot render for placeholders that keep their data, and swaps
 * placeholders back once the registry can render them again.
 */
export function sanitizeLayout(
  layout: LayoutEnvelope,
  registry: PanelRegistry,
): { layout: LayoutEnvelope; unavailable: UnavailablePanel[] } {
  const unavailable: UnavailablePanel[] = []
  const panels = Object.entries(layout.dockview.panels).map(
    ([panelId, panel]): [string, SerializedPanel] => {
      const placeholder =
        panel.contentComponent === UNAVAILABLE_PANEL
          ? UnavailableParams.safeParse(panel.params).data
          : undefined
      const type = placeholder ? placeholder.originalType : (panel.contentComponent ?? '')
      const params: unknown = placeholder ? placeholder.originalParams : panel.params
      // dockview omits empty params when saving and passes {} to the panel when loading.
      const resolution = registry.resolve(type, params ?? {})
      if (resolution.ok) return [panelId, placeholder ? withContent(panel, type, params) : panel]

      const { reason } = resolution
      unavailable.push({ panelId, type, reason })
      const kept = { originalType: type, reason, originalParams: params }
      return [panelId, withContent(panel, UNAVAILABLE_PANEL, kept)]
    },
  )
  const dockview = { ...layout.dockview, panels: Object.fromEntries(panels) }
  return { layout: { ...layout, dockview }, unavailable }
}

function withContent(panel: SerializedPanel, type: string, params: unknown): SerializedPanel {
  const { params: _replaced, ...rest } = panel
  const next: SerializedPanel = { ...rest, contentComponent: type }
  if (params !== undefined) next.params = params as NonNullable<SerializedPanel['params']>
  return next
}
