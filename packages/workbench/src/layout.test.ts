import { test, expect } from 'vitest'
import { z } from 'zod'
import { LayoutEnvelope, migrateLayout, sanitizeLayout, UNAVAILABLE_PANEL } from './layout.ts'
import { createPanelRegistry, definePanel } from './panels.ts'
const valid = {
  version: 1,
  preset: null,
  workspaceId: 'main',
  dockview: {
    grid: { root: { type: 'branch', data: [] }, width: 10, height: 20, orientation: 'HORIZONTAL' },
    panels: {},
    future: 42,
  },
}
test('retains dockview fields and migrates one version', () => {
  expect(migrateLayout(valid)).toEqual({ ok: true, layout: valid, migrated: false })
  expect(
    migrateLayout({ ...valid, version: 0 }, [
      { from: 0, migrate: (raw) => ({ ...raw, version: 1 }) },
    ]),
  ).toEqual({ ok: true, layout: valid, migrated: true })
})
test.each([null, [], 'text'])('rejects non-objects', (value) =>
  expect(migrateLayout(value)).toEqual({ ok: false, reason: 'not_an_object' }),
)
test('distinguishes invalid, newer and failed migrations', () => {
  expect(migrateLayout({ ...valid, version: 2 })).toEqual({ ok: false, reason: 'newer_version' })
  expect(migrateLayout({ ...valid, workspaceId: undefined })).toEqual({
    ok: false,
    reason: 'invalid',
  })
  expect(
    migrateLayout({ ...valid, version: 0 }, [
      {
        from: 0,
        migrate() {
          throw Error()
        },
      },
    ]),
  ).toEqual({ ok: false, reason: 'migration_failed' })
})

const panel = (type: string, params: z.ZodType) =>
  definePanel({
    type,
    title: (t) => t('app.name'),
    component: () => null,
    icon: () => null,
    params,
  })
const note = panel('test.note', z.object({ text: z.string() }))
const plain = panel('test.plain', z.object({}))
const registry = createPanelRegistry([note, plain])

function layoutWith(panels: Record<string, Record<string, unknown>>) {
  return LayoutEnvelope.parse({ ...valid, dockview: { ...valid.dockview, panels } })
}

test('replaces an unknown panel with a placeholder that keeps its data', () => {
  const layout = layoutWith({
    a: { id: 'a', contentComponent: 'gone.panel', title: 'Gone', params: { n: 1 } },
  })
  const result = sanitizeLayout(layout, registry)

  expect(result.unavailable).toEqual([
    { panelId: 'a', type: 'gone.panel', reason: 'unknown_panel' },
  ])
  expect(result.layout.dockview.panels.a).toEqual({
    id: 'a',
    contentComponent: UNAVAILABLE_PANEL,
    title: 'Gone',
    params: { originalType: 'gone.panel', reason: 'unknown_panel', originalParams: { n: 1 } },
  })
  expect(result.layout.dockview).toMatchObject({ future: 42 })
  expect(layout.dockview.panels.a?.contentComponent).toBe('gone.panel')
})

test('replaces a panel with invalid parameters', () => {
  const layout = layoutWith({ a: { id: 'a', contentComponent: note.type, params: { text: 1 } } })
  const result = sanitizeLayout(layout, registry)

  expect(result.unavailable).toEqual([{ panelId: 'a', type: note.type, reason: 'invalid_params' }])
  expect(result.layout.dockview.panels.a?.params).toEqual({
    originalType: note.type,
    reason: 'invalid_params',
    originalParams: { text: 1 },
  })
})

test('restores a placeholder once its panel is available again', () => {
  const original = layoutWith({
    a: { id: 'a', contentComponent: note.type, params: { text: 'hi' } },
    b: { id: 'b', contentComponent: plain.type },
  })
  const hidden = sanitizeLayout(original, createPanelRegistry([]))
  // Saved layouts pass through JSON, which drops an undefined originalParams.
  const saved = LayoutEnvelope.parse(JSON.parse(JSON.stringify(hidden.layout)))
  const restored = sanitizeLayout(saved, registry)

  expect(restored.unavailable).toEqual([])
  expect(restored.layout).toStrictEqual(original)
})

test('updates the reason of a placeholder that still cannot be restored', () => {
  const placeholder = {
    id: 'a',
    contentComponent: UNAVAILABLE_PANEL,
    params: { originalType: note.type, reason: 'unknown_panel', originalParams: { text: 1 } },
  }
  const result = sanitizeLayout(layoutWith({ a: placeholder }), registry)

  expect(result.unavailable).toEqual([{ panelId: 'a', type: note.type, reason: 'invalid_params' }])
  expect(result.layout.dockview.panels.a?.params).toEqual({
    ...placeholder.params,
    reason: 'invalid_params',
  })
})

test('wraps a damaged placeholder once and then leaves it alone', () => {
  const layout = layoutWith({
    a: { id: 'a', contentComponent: UNAVAILABLE_PANEL, params: { x: 1 } },
  })
  const once = sanitizeLayout(layout, registry)

  expect(once.layout.dockview.panels.a?.params).toEqual({
    originalType: UNAVAILABLE_PANEL,
    reason: 'unknown_panel',
    originalParams: { x: 1 },
  })
  expect(sanitizeLayout(once.layout, registry).layout).toEqual(once.layout)
})

test('leaves valid panels untouched', () => {
  const layout = layoutWith({
    a: { id: 'a', contentComponent: note.type, params: { text: 'hi', extra: true }, pinned: true },
    // dockview omits empty params when it serialises a panel.
    b: { id: 'b', contentComponent: plain.type },
  })
  const result = sanitizeLayout(layout, registry)

  expect(result.unavailable).toEqual([])
  expect(result.layout).toStrictEqual(layout)
})

test.each([
  ['an array', Object.assign([], { version: 1 })],
  ['null', null],
  ['a primitive', 1],
])('fails a migration that returns %s', (_name, returned) => {
  const migrate = () => returned as unknown as Record<string, unknown>
  expect(migrateLayout({ ...valid, version: 0 }, [{ from: 0, migrate }])).toEqual({
    ok: false,
    reason: 'migration_failed',
  })
})

test('fails when the chain has no migration for the saved version', () => {
  const later = { from: 1, migrate: (raw: Record<string, unknown>) => raw }
  expect(migrateLayout({ ...valid, version: 0 }, [later])).toEqual({
    ok: false,
    reason: 'migration_failed',
  })
})
