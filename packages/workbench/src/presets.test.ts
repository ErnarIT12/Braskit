import { expect, test } from 'vitest'
import { presetOrder, UserPreset, type BuiltinPreset } from './presets.ts'

const layout = {
  version: 1,
  preset: null,
  workspaceId: 'main',
  dockview: {
    grid: { root: { type: 'branch', data: [] }, width: 10, height: 20, orientation: 'HORIZONTAL' },
    panels: {},
  },
}
const saved = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Mine',
  layout,
  createdAt: '2026-12-01T10:00:00Z',
}
const builtin = (id: string): BuiltinPreset => ({ id, title: () => id, build: () => {} })
const user = (digit: number, createdAt: string) =>
  UserPreset.parse({ ...saved, id: `00000000-0000-4000-8000-00000000000${digit}`, createdAt })

test('lists built-in presets as given, then user presets by creation time', () => {
  const later = user(1, '2026-12-01T10:00:00.500Z')
  const earlier = user(2, '2026-12-01T10:00:00Z')
  const own = [later, earlier]

  expect(presetOrder([builtin('standard'), builtin('focus')], own)).toEqual([
    { kind: 'builtin', id: 'standard' },
    { kind: 'builtin', id: 'focus' },
    { kind: 'user', id: earlier.id },
    { kind: 'user', id: later.id },
  ])
  expect(own).toEqual([later, earlier])
})

test('trims the name of a user preset', () => {
  expect(UserPreset.parse({ ...saved, name: '  Mine  ' }).name).toBe('Mine')
})

test.each([
  { id: 'not-a-uuid' },
  { name: '   ' },
  { name: 'x'.repeat(61) },
  { layout: { ...layout, version: 2 } },
  { createdAt: 'yesterday' },
])('rejects a damaged user preset: %o', (damage) => {
  expect(UserPreset.safeParse({ ...saved, ...damage }).success).toBe(false)
})
