import { test, expect } from 'vitest'
import { z } from 'zod'
import { definePanel, createPanelRegistry } from './panels.ts'
const def = definePanel({
  type: 'test.panel',
  title: (t) => t('app.name'),
  component: () => null,
  icon: () => null,
  params: z.string(),
})
test('defaults and registry validation', () => {
  expect(def).toMatchObject({
    multiInstance: false,
    defaultPlacement: 'center',
    commands: [],
    keybindings: [],
  })
  expect(() => createPanelRegistry([def, def])).toThrow()
  expect(() => createPanelRegistry([{ ...def, type: 'Bad Type' }])).toThrow()
})
test('resolves validated parameters', () => {
  const registry = createPanelRegistry([def])
  expect(registry.resolve(def.type, 'ok')).toEqual({ ok: true, def, params: 'ok' })
  expect(registry.resolve(def.type, 1)).toEqual({ ok: false, reason: 'invalid_params' })
  expect(registry.resolve('missing', 1)).toEqual({ ok: false, reason: 'unknown_panel' })
})
