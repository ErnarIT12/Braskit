import { test, expect } from 'vitest'
import { migrateLayout } from './layout.ts'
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
