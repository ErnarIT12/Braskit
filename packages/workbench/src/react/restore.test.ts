import { expect, test } from 'vitest'
import { z } from 'zod'
import { createPanelRegistry, definePanel } from '../panels.ts'
import { UNAVAILABLE_PANEL } from '../layout.ts'
import { restoreLayout, restorePresets } from './restore.ts'

const panel = (type: string) =>
  definePanel({
    type,
    title: () => type,
    icon: () => null,
    params: z.object({}),
    component: () => null,
  })
const registry = createPanelRegistry([panel('welcome'), panel('server')])

function envelope(contentComponent: string, version = 1) {
  return {
    version,
    preset: 'standard',
    workspaceId: 'main',
    dockview: {
      grid: {
        root: { type: 'branch', data: [{ type: 'leaf', data: { id: '1', views: ['p1'] } }] },
        width: 800,
        height: 600,
        orientation: 'HORIZONTAL',
      },
      panels: { p1: { id: 'p1', contentComponent } },
    },
  }
}

test('a missing or corrupt read falls back to the default layout', () => {
  expect(restoreLayout({ kind: 'missing' }, registry)).toEqual({
    kind: 'default',
    reason: 'missing',
  })
  expect(restoreLayout({ kind: 'corrupt' }, registry)).toEqual({
    kind: 'default',
    reason: 'corrupt',
  })
})

test('values that are not layouts fall back with the reason', () => {
  const read = (value: unknown) => restoreLayout({ kind: 'value', value }, registry)
  expect(read('text')).toEqual({ kind: 'default', reason: 'not_an_object' })
  expect(read(null)).toEqual({ kind: 'default', reason: 'not_an_object' })
  expect(read(envelope('welcome', 2))).toEqual({ kind: 'default', reason: 'newer_version' })
  expect(read({ version: 1, preset: null })).toEqual({ kind: 'default', reason: 'invalid' })
  // There is no migration from version 0.
  expect(read(envelope('welcome', 0))).toEqual({ kind: 'default', reason: 'migration_failed' })
})

test('a valid layout is returned as it was saved', () => {
  const result = restoreLayout({ kind: 'value', value: envelope('welcome') }, registry)
  expect(result).toMatchObject({ kind: 'layout', unavailable: [] })
  expect(result.kind === 'layout' && result.layout.dockview.panels.p1?.contentComponent).toBe(
    'welcome',
  )
})

test('an unknown panel becomes a placeholder and is reported', () => {
  const result = restoreLayout({ kind: 'value', value: envelope('terminal') }, registry)
  expect(result.kind === 'layout' && result.unavailable).toEqual([
    { panelId: 'p1', type: 'terminal', reason: 'unknown_panel' },
  ])
  expect(result.kind === 'layout' && result.layout.dockview.panels.p1?.contentComponent).toBe(
    UNAVAILABLE_PANEL,
  )
})

const preset = (name: string) => ({
  id: crypto.randomUUID(),
  name,
  layout: envelope('welcome'),
  createdAt: '2026-12-01T10:00:00.000Z',
})

test('presets that were never saved are not a failure', () => {
  expect(restorePresets({ kind: 'missing' })).toEqual({ presets: [], failed: false })
})

test('every preset is checked on its own and bad ones are dropped', () => {
  const good = preset('Mine')
  const result = restorePresets({ kind: 'value', value: [good, { id: 'nope' }, 7] })
  expect(result.presets.map((entry) => entry.id)).toEqual([good.id])
  expect(result.failed).toBe(true)
})

test('presets that all load are not a failure', () => {
  const result = restorePresets({ kind: 'value', value: [preset('A'), preset('B')] })
  expect(result.presets).toHaveLength(2)
  expect(result.failed).toBe(false)
})

test('corrupt storage or a value that is not a list is a failure with no presets', () => {
  expect(restorePresets({ kind: 'corrupt' })).toEqual({ presets: [], failed: true })
  expect(restorePresets({ kind: 'value', value: { not: 'a list' } })).toEqual({
    presets: [],
    failed: true,
  })
})
