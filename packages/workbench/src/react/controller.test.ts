import type { StorageRead } from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { createPanelRegistry, definePanel } from '../panels.ts'
import type { BuiltinPreset } from '../presets.ts'
import { asDockviewApi, createMemoryStorage, FakeDockview } from '../../test/fake-dockview.ts'
import { createWorkbenchController, type WorkbenchNotice } from './controller.ts'

const panel = (
  type: string,
  extra: { multiInstance?: boolean; defaultPlacement?: 'left' | 'right' | 'bottom' } = {},
) =>
  definePanel({
    type,
    title: () => type,
    icon: () => null,
    params: z.object({}),
    component: () => null,
    ...extra,
  })
const needsId = definePanel({
  type: 'needs-id',
  title: () => 'Needs id',
  icon: () => null,
  params: z.object({ id: z.string() }),
  component: () => null,
})
const registry = createPanelRegistry([
  panel('welcome'),
  panel('server'),
  panel('note', { multiInstance: true }),
  panel('side', { defaultPlacement: 'left' }),
  panel('log', { defaultPlacement: 'bottom' }),
  needsId,
])
const presets: BuiltinPreset[] = [
  {
    id: 'standard',
    title: () => 'Standard',
    build(builder) {
      const welcome = builder.addPanel({ type: 'welcome' })
      builder.addPanel({
        type: 'server',
        position: { referencePanel: welcome, direction: 'below' },
      })
    },
  },
  {
    id: 'focus',
    title: () => 'Focus',
    build: (builder) => void builder.addPanel({ type: 'welcome' }),
  },
]

const timers = {
  setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}
const i18n = createI18n('en')

type Memory = ReturnType<typeof createMemoryStorage>
/** Ways for a test to get between the controller and the storage or the notices. */
type Hooks = {
  get?(key: string, memory: Memory): Promise<StorageRead>
  set?(key: string, value: unknown, memory: Memory): Promise<void>
  onNotice?(notice: WorkbenchNotice): void
}

function setup(initial: Parameters<typeof createMemoryStorage>[0] = {}, hooks: Hooks = {}) {
  const fake = new FakeDockview({
    knownComponents: [...registry.list().map((def) => def.type), 'workbench.unavailable'],
  })
  const storage = createMemoryStorage(initial)
  const reachable = {
    get: (key: string) => (hooks.get ? hooks.get(key, storage) : storage.get(key)),
    set: (key: string, value: unknown) =>
      hooks.set ? hooks.set(key, value, storage) : storage.set(key, value),
  }
  const notices: WorkbenchNotice[] = []
  const ui = { openPalette: vi.fn(), openSavePresetDialog: vi.fn() }
  const controller = createWorkbenchController(asDockviewApi(fake), {
    registry,
    presets,
    defaultPresetId: 'standard',
    storage: reachable,
    timers,
    getT: () => i18n.t,
    onNotice: (notice) => {
      notices.push(notice)
      hooks.onNotice?.(notice)
    },
    ui,
  })
  return { fake, storage, notices, ui, controller }
}

const types = (fake: FakeDockview) => fake.panels.map((candidate) => candidate.api.component)

/** A saved layout with one panel per given component. */
function savedLayout(...components: string[]) {
  const source = new FakeDockview()
  for (const component of components) source.addPanel({ id: component, component })
  return { version: 1, preset: 'focus', workspaceId: 'main', dockview: source.toJSON() }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
})

test('without a saved layout it builds the default preset and says nothing', async () => {
  const { fake, notices, controller } = setup()
  await controller.start()
  expect(types(fake)).toEqual(['welcome', 'server'])
  expect(notices).toEqual([])
  controller.dispose()
})

test('a corrupt layout file falls back to the default and tells the user', async () => {
  const { fake, notices, storage, controller } = setup({ 'layout.main': { kind: 'corrupt' } })
  await controller.start()
  expect(types(fake)).toEqual(['welcome', 'server'])
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'corrupt' }])
  // The storage already set the broken file aside, so there is nothing to copy.
  expect(storage.keysWritten()).not.toContain('layout.main.unrestored')
  controller.dispose()
})

test('a layout that is not an object is kept aside and replaced by the default', async () => {
  const { storage, notices, controller } = setup({
    'layout.main': { kind: 'value', value: 'text' },
  })
  await controller.start()
  expect(storage.read('layout.main.unrestored')).toBe('text')
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'not_an_object' }])
  controller.dispose()
})

test('a layout from a newer version is copied before anything overwrites it', async () => {
  const raw = { ...savedLayout('welcome'), version: 2 }
  const { fake, storage, notices, controller } = setup({
    'layout.main': { kind: 'value', value: raw },
  })
  await controller.start()
  expect(types(fake)).toEqual(['welcome', 'server'])
  expect(storage.read('layout.main.unrestored')).toEqual(raw)
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'newer_version' }])
  await controller.flush()
  await vi.advanceTimersByTimeAsync(300)
  // The copy comes first, then the regular save of the default layout.
  expect(storage.keysWritten()).toEqual(['layout.main.unrestored', 'layout.main'])
  controller.dispose()
})

test('a layout that dockview refuses is cleared, copied aside and replaced by the default', async () => {
  const raw = savedLayout('welcome')
  const { fake, storage, notices, controller } = setup({
    'layout.main': { kind: 'value', value: raw },
  })
  fake.failFromJSON = new Error('bad layout')
  await controller.start()
  fake.failFromJSON = undefined
  expect(storage.read('layout.main.unrestored')).toEqual(raw)
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'invalid' }])
  controller.dispose()
})

test('a valid layout is loaded and a panel of an unknown type is reported', async () => {
  const raw = savedLayout('welcome', 'terminal')
  const { fake, notices, storage, controller } = setup({
    'layout.main': { kind: 'value', value: raw },
  })
  await controller.start()
  expect(types(fake)).toEqual(['welcome', 'workbench.unavailable'])
  expect(notices).toEqual([{ kind: 'panels_unavailable', detail: 'terminal' }])
  expect(storage.keysWritten()).not.toContain('layout.main.unrestored')
  controller.dispose()
})

test('presets with one broken entry keep the valid one and the original array aside', async () => {
  const good = {
    id: crypto.randomUUID(),
    name: 'Mine',
    layout: savedLayout('welcome'),
    createdAt: '2026-12-01T10:00:00.000Z',
  }
  const raw = [good, { id: 'broken' }]
  const { storage, notices, controller } = setup({ presets: { kind: 'value', value: raw } })
  await controller.start()
  expect(controller.userPresets.getState().map((preset) => preset.id)).toEqual([good.id])
  expect(storage.read('presets.unrestored')).toEqual(raw)
  expect(notices).toEqual([{ kind: 'presets_restore_failed', detail: 'invalid' }])
  controller.dispose()
})

test('layout changes are saved once they have settled and flush writes at once', async () => {
  const { fake, storage, controller } = setup()
  await controller.start()
  await vi.advanceTimersByTimeAsync(300)
  storage.writes.length = 0

  fake.addPanel({ id: 'extra', component: 'welcome' })
  fake.addPanel({ id: 'extra2', component: 'welcome' })
  await vi.advanceTimersByTimeAsync(299)
  expect(storage.writes).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(storage.writes).toHaveLength(1)
  expect(storage.writes[0]?.[0]).toBe('layout.main')
  expect(storage.writes[0]?.[1]).toMatchObject({
    version: 1,
    preset: 'standard',
    workspaceId: 'main',
    dockview: fake.toJSON(),
  })

  storage.writes.length = 0
  fake.addPanel({ id: 'extra3', component: 'server' })
  await controller.flush()
  expect(storage.keysWritten()).toEqual(['layout.main'])
  expect(vi.getTimerCount()).toBe(0)
  controller.dispose()
})

test('nothing is saved over a layout that could not be read or copied', async () => {
  const unreadable = setup()
  unreadable.storage.unreadable.add('layout.main')
  await unreadable.controller.start()
  unreadable.fake.addPanel({ id: 'extra', component: 'welcome' })
  await unreadable.controller.flush()
  expect(unreadable.storage.keysWritten()).not.toContain('layout.main')
  expect(unreadable.notices).toEqual([{ kind: 'layout_restore_failed', detail: 'unreadable' }])
  unreadable.controller.dispose()

  const raw = { ...savedLayout('welcome'), version: 2 }
  const uncopied = setup({ 'layout.main': { kind: 'value', value: raw } })
  uncopied.storage.failing.add('layout.main.unrestored')
  await uncopied.controller.start()
  uncopied.fake.addPanel({ id: 'extra', component: 'welcome' })
  await uncopied.controller.flush()
  expect(uncopied.storage.keysWritten()).not.toContain('layout.main')
  uncopied.controller.dispose()
})

test('dispose stops saving, writes what is pending and leaves no timers or subscriptions', async () => {
  const { fake, storage, controller } = setup()
  await controller.start()
  await vi.advanceTimersByTimeAsync(300)
  storage.writes.length = 0
  fake.addPanel({ id: 'extra', component: 'welcome' })

  controller.dispose()
  await vi.advanceTimersByTimeAsync(0)
  expect(storage.keysWritten()).toEqual(['layout.main'])
  expect(fake.subscriptions()).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

test('opening a single-instance panel that is already open focuses it', async () => {
  const { fake, controller } = setup()
  await controller.start()
  const before = fake.panels.length

  controller.openPanel('server')
  expect(fake.panels).toHaveLength(before)
  expect(fake.focused).toEqual(['server'])
  controller.dispose()
})

test('a multi-instance panel opens again with its own id', async () => {
  const { fake, controller } = setup()
  await controller.start()

  controller.openPanel('note')
  controller.openPanel('note')
  expect(
    fake.panels.map((candidate) => candidate.id).filter((id) => id.startsWith('note')),
  ).toEqual(['note', 'note-2'])
  controller.dispose()
})

test('a center panel joins the active group and an edge panel splits from it', async () => {
  const { fake, controller } = setup()
  await controller.start()
  const active = fake.activeGroup
  const groupsBefore = fake.groups.length

  controller.openPanel('note')
  expect(fake.getPanel('note')?.group).toBe(active)
  expect(fake.groups).toHaveLength(groupsBefore)

  controller.openPanel('side')
  expect(fake.groups).toHaveLength(groupsBefore + 1)
  expect(fake.groups.indexOf(fake.getPanel('side')?.group as never)).toBeLessThan(
    fake.groups.indexOf(active as never),
  )

  controller.openPanel('log')
  expect(fake.groups).toHaveLength(groupsBefore + 2)
  controller.dispose()
})

test('a panel that cannot be opened is skipped without an error', async () => {
  const { fake, controller } = setup()
  await controller.start()
  const before = fake.panels.length

  controller.openPanel('missing')
  controller.openPanel('needs-id')
  controller.openPanel('needs-id', { id: 7 })
  expect(fake.panels).toHaveLength(before)

  controller.openPanel('needs-id', { id: 'a' })
  expect(fake.panels).toHaveLength(before + 1)
  controller.dispose()
})

test('applyPresetAt applies presets in order and ignores an index that does not exist', async () => {
  const { fake, controller } = setup()
  await controller.start()

  controller.applyPresetAt(1)
  expect(types(fake)).toEqual(['welcome'])
  controller.applyPresetAt(0)
  expect(types(fake)).toEqual(['welcome', 'server'])

  const before = fake.toJSON()
  controller.applyPresetAt(42)
  controller.applyPresetAt(-1)
  expect(fake.toJSON()).toEqual(before)
  controller.dispose()
})

test('the layout that is saved names the preset applied last', async () => {
  const { storage, controller } = setup()
  await controller.start()
  controller.applyPreset('focus')
  await controller.flush()
  expect(storage.read('layout.main')).toMatchObject({ preset: 'focus' })
  controller.dispose()
})

test('resetLayout goes back to the default preset', async () => {
  const { fake, controller } = setup()
  await controller.start()
  controller.applyPreset('focus')
  controller.openPanel('note')

  controller.resetLayout()
  expect(types(fake)).toEqual(['welcome', 'server'])
  controller.dispose()
})

test('saving the layout as a preset stores it and lists it after the built-in ones', async () => {
  const { fake, storage, controller } = setup()
  await controller.start()
  controller.openPanel('note')
  const saved = fake.toJSON()

  controller.saveLayoutAsPreset('  My layout  ')
  const [preset] = controller.userPresets.getState()
  expect(preset).toMatchObject({
    name: 'My layout',
    layout: { workspaceId: 'main', dockview: saved },
  })
  expect(storage.read('presets')).toEqual(controller.userPresets.getState())

  controller.resetLayout()
  controller.applyPresetAt(2)
  expect(types(fake)).toEqual(['welcome', 'server', 'note'])
  controller.dispose()
})

test('a name that is empty or too long does not save a preset', async () => {
  const { controller } = setup()
  await controller.start()
  controller.saveLayoutAsPreset('   ')
  controller.saveLayoutAsPreset('x'.repeat(61))
  expect(controller.userPresets.getState()).toEqual([])
  controller.dispose()
})

test('applying a saved preset keeps the current layout when dockview refuses it', async () => {
  const { fake, notices, controller } = setup()
  await controller.start()
  controller.saveLayoutAsPreset('Mine')
  controller.applyPreset('focus')
  const before = fake.panels.map((candidate) => candidate.id)

  fake.failNextFromJSON = new Error('bad layout')
  controller.applyPreset(controller.userPresets.getState()[0]?.id ?? '')
  // Dockview empties itself on failure; the previous layout is loaded again.
  expect(fake.panels.map((candidate) => candidate.id)).toEqual(before)
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'invalid' }])
  controller.dispose()
})

test('applying an unknown preset id does nothing', async () => {
  const { fake, controller } = setup()
  await controller.start()
  const before = fake.toJSON()
  controller.applyPreset('missing')
  expect(fake.toJSON()).toEqual(before)
  controller.dispose()
})

test('the palette and save dialog requests go to the interface', async () => {
  const { ui, controller } = setup()
  controller.openPalette()
  controller.openSavePresetDialog()
  expect(ui.openPalette).toHaveBeenCalledTimes(1)
  expect(ui.openSavePresetDialog).toHaveBeenCalledTimes(1)
  controller.dispose()
})

async function withThreeGroups() {
  const context = setup()
  await context.controller.start()
  context.controller.applyPreset('focus')
  context.controller.openPanel('side')
  context.controller.openPanel('log')
  const [first, second, third] = context.fake.groups
  if (!first || !second || !third) throw new Error('expected three groups')
  return { ...context, first, second, third }
}

test('F6 focuses the active panel of the next group, and Shift+F6 of the previous one', async () => {
  const { fake, controller, first, second, third } = await withThreeGroups()
  fake.activeGroup = first
  fake.focused.length = 0

  controller.focusGroup('next')
  expect(fake.activeGroup).toBe(second)
  expect(fake.focused).toEqual([second.activePanel?.id])

  controller.focusGroup('next')
  controller.focusGroup('next')
  expect(fake.activeGroup).toBe(first)
  controller.focusGroup('previous')
  expect(fake.activeGroup).toBe(third)
  expect(fake.focused.at(-1)).toBe(third.activePanel?.id)
  controller.dispose()
})

test('groups that are hidden or empty are skipped', async () => {
  const { fake, controller, first, second, third } = await withThreeGroups()
  fake.activeGroup = first
  second.api.isVisible = false

  controller.focusGroup('next')
  expect(fake.activeGroup).toBe(third)

  third.activePanel = undefined
  controller.focusGroup('next')
  expect(fake.activeGroup).toBe(first)
  controller.dispose()
})

test('with a single group its panel takes focus, and with no group nothing happens', async () => {
  const { fake, controller } = setup()
  await controller.start()
  controller.applyPreset('focus')
  const only = fake.groups[0]
  fake.focused.length = 0

  controller.focusGroup('next')
  expect(fake.activeGroup).toBe(only)
  expect(fake.focused).toEqual(['welcome'])

  fake.clear()
  expect(() => controller.focusGroup('previous')).not.toThrow()
  controller.dispose()
})

test('popping out sends the active group to a window with the page for popouts', async () => {
  const { fake, controller } = setup()
  await controller.start()

  controller.popoutActiveGroup()
  expect(fake.popoutCalls).toEqual([
    { group: fake.activeGroup, options: { popoutUrl: '/popout.html' } },
  ])
  controller.dispose()
})

test('a group that is already in a window, or no group at all, is not popped out', async () => {
  const { fake, controller } = setup()
  await controller.start()
  const group = fake.activeGroup
  if (!group) throw new Error('expected an active group')
  group.api.location = { type: 'popout' }
  controller.popoutActiveGroup()

  fake.clear()
  controller.popoutActiveGroup()
  expect(fake.popoutCalls).toEqual([])
  controller.dispose()
})

test('a window that cannot be opened is reported to the console and nothing else', async () => {
  const { fake, notices, controller } = setup()
  await controller.start()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  fake.addPopoutGroup = () => Promise.reject(new Error('blocked'))

  controller.popoutActiveGroup()
  await vi.advanceTimersByTimeAsync(0)
  expect(log).toHaveBeenCalledTimes(1)
  expect(notices).toEqual([])
  log.mockRestore()
  controller.dispose()
})

function stubWindow() {
  const listeners = new Map<string, Set<() => void>>()
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: () => void) => {
      const set = listeners.get(type) ?? new Set()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener: (type: string, listener: () => void) =>
      listeners.get(type)?.delete(listener),
  })
  return {
    count: (type: string) => listeners.get(type)?.size ?? 0,
    fire: (type: string) => {
      for (const listener of listeners.get(type) ?? []) listener()
    },
  }
}

const savedPopouts = (storage: ReturnType<typeof createMemoryStorage>) =>
  (storage.read('layout.main') as { dockview: { popoutGroups?: unknown[] } }).dockview.popoutGroups

test('on unload the layout is saved with its windows, and closing them afterwards is not saved', async () => {
  const win = stubWindow()
  const { fake, storage, controller } = setup()
  await controller.start()
  await vi.advanceTimersByTimeAsync(300)
  fake.openPopout({} as Document)
  const [popout] = fake.popouts

  win.fire('beforeunload')
  await vi.advanceTimersByTimeAsync(0)
  expect(savedPopouts(storage)).toHaveLength(1)

  // Windows close together with the page; that must not replace the saved layout.
  if (popout) fake.closePopout(popout)
  await vi.advanceTimersByTimeAsync(300)
  expect(savedPopouts(storage)).toHaveLength(1)
  controller.dispose()
  vi.unstubAllGlobals()
})

test('saving resumes when the page stays open after all', async () => {
  const win = stubWindow()
  const { fake, storage, controller } = setup()
  await controller.start()
  fake.openPopout({} as Document)
  win.fire('beforeunload')
  await vi.advanceTimersByTimeAsync(0)

  const [popout] = fake.popouts
  await vi.advanceTimersByTimeAsync(1000)
  if (popout) fake.closePopout(popout)
  await vi.advanceTimersByTimeAsync(300)
  expect(savedPopouts(storage)).toBeUndefined()
  controller.dispose()
  vi.unstubAllGlobals()
})

test('the unload listener and its timer go away with the controller', async () => {
  const win = stubWindow()
  const { controller } = setup()
  await controller.start()
  expect(win.count('beforeunload')).toBe(1)

  win.fire('beforeunload')
  controller.dispose()
  expect(win.count('beforeunload')).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  vi.unstubAllGlobals()
})

test('the position and size of a saved window reach dockview as they were saved', async () => {
  const layout = savedLayout('welcome')
  const popoutGroups = [
    {
      data: { id: '9', views: ['server'] },
      gridReferenceGroup: '1',
      position: { left: 40, top: 60, width: 1024, height: 768 },
    },
  ]
  const raw = { ...layout, dockview: { ...layout.dockview, popoutGroups } }
  const { fake, controller } = setup({ 'layout.main': { kind: 'value', value: raw } })
  await controller.start()
  expect(fake.fromJSONCalls[0]).toHaveProperty('popoutGroups', popoutGroups)
  controller.dispose()
})

/** A saved layout with one panel in the grid and one in a window. */
function savedWithWindow() {
  const source = new FakeDockview()
  source.addPanel({ id: 'welcome', component: 'welcome' })
  const server = source.addPanel({
    id: 'server',
    component: 'server',
    position: { referencePanel: 'welcome', direction: 'right' },
  })
  source.openPopout({} as Document, server.group)
  return { version: 1, preset: 'standard', workspaceId: 'main', dockview: source.toJSON() }
}
const withWindow = () => ({ 'layout.main': { kind: 'value' as const, value: savedWithWindow() } })
const windowOpensAfter = (ms: number) => (fake: FakeDockview) => void (fake.popoutOpenDelayMs = ms)

test('nothing is written while the windows of a restored layout open, and the layout then keeps them', async () => {
  const { fake, storage, controller } = setup(withWindow())
  windowOpensAfter(500)(fake)
  await controller.start()
  expect(fake.popouts).toHaveLength(0)

  await vi.advanceTimersByTimeAsync(300)
  await controller.flush()
  expect(storage.keysWritten()).toEqual([])

  await vi.advanceTimersByTimeAsync(200)
  expect(fake.popouts).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(300)
  expect(savedPopouts(storage)).toHaveLength(1)
  controller.dispose()
})

test('a saved singleton cannot be reopened while its window is still being restored', async () => {
  const { fake, controller } = setup(withWindow())
  windowOpensAfter(20_000)(fake)
  await controller.start()

  controller.openPanel('server')
  expect(types(fake)).toEqual(['welcome'])
  controller.openPanel('side')
  expect(types(fake)).toContain('side')
  fake.getPanel('welcome')?.api.close()
  controller.openPanel('welcome')
  expect(types(fake)).toContain('welcome')

  await vi.advanceTimersByTimeAsync(10_001)
  controller.openPanel('server')
  expect(types(fake)).not.toContain('server')

  await vi.advanceTimersByTimeAsync(9_999)
  controller.openPanel('server')
  expect(types(fake).filter((type) => type === 'server')).toHaveLength(1)
  expect(fake.focused.at(-1)).toBe('server')
  controller.dispose()
})

test('replacing a layout clears the old reserved window panels', async () => {
  const { fake, controller } = setup(withWindow())
  windowOpensAfter(20_000)(fake)
  await controller.start()

  controller.openPanel('server')
  expect(types(fake)).not.toContain('server')
  controller.applyPreset('focus')
  controller.openPanel('server')
  expect(types(fake)).toEqual(['welcome', 'server'])

  await vi.advanceTimersByTimeAsync(20_000)
  expect(types(fake)).toEqual(['welcome', 'server'])
  expect(fake.violations).toEqual([])
  controller.dispose()
})

test('leaving the page while the windows open writes nothing', async () => {
  const win = stubWindow()
  const { fake, storage, controller } = setup(withWindow())
  windowOpensAfter(500)(fake)
  await controller.start()

  win.fire('beforeunload')
  await vi.advanceTimersByTimeAsync(0)
  expect(storage.keysWritten()).toEqual([])
  controller.dispose()
  vi.unstubAllGlobals()
})

test('a change made while the windows open is saved after them, together with them', async () => {
  const { fake, storage, controller } = setup(withWindow())
  windowOpensAfter(500)(fake)
  await controller.start()

  controller.openPanel('note')
  await vi.advanceTimersByTimeAsync(400)
  expect(storage.keysWritten()).toEqual([])

  await vi.advanceTimersByTimeAsync(100 + 300)
  const saved = storage.read('layout.main') as {
    dockview: { popoutGroups?: unknown[]; panels: Record<string, unknown> }
  }
  expect(saved.dockview.popoutGroups).toHaveLength(1)
  expect(Object.keys(saved.dockview.panels)).toContain('note')
  controller.dispose()
})

test('a window that fails to open leaves its group in the saved grid', async () => {
  const { fake, storage, controller } = setup(withWindow())
  fake.popoutRestoration = 'reject'
  windowOpensAfter(500)(fake)
  await controller.start()

  await vi.advanceTimersByTimeAsync(500 + 300)
  const saved = storage.read('layout.main') as {
    dockview: { popoutGroups?: unknown[]; panels: Record<string, unknown> }
  }
  expect(saved.dockview.popoutGroups).toBeUndefined()
  expect(Object.keys(saved.dockview.panels).sort()).toEqual(['server', 'welcome'])
  controller.dispose()
})

test('saving resumes after ten seconds when the windows never settle', async () => {
  const { fake, storage, controller } = setup(withWindow())
  fake.popoutRestoration = 'hang'
  await controller.start()

  await vi.advanceTimersByTimeAsync(9_999)
  await controller.flush()
  controller.openPanel('note')
  await vi.advanceTimersByTimeAsync(300)
  expect(storage.keysWritten()).toEqual([])

  await vi.advanceTimersByTimeAsync(1 + 300)
  expect(storage.keysWritten()).toEqual(['layout.main'])
  controller.dispose()
})

test('a restored layout without windows is not written back', async () => {
  const { storage, controller } = setup({
    'layout.main': { kind: 'value', value: savedLayout('welcome') },
  })
  await controller.start()
  await vi.advanceTimersByTimeAsync(1_000)
  await controller.flush()
  expect(storage.keysWritten()).toEqual([])
  controller.dispose()
})

test('flushing while the windows of an applied layout open writes nothing', async () => {
  const preset = {
    id: crypto.randomUUID(),
    name: 'Mine',
    layout: savedWithWindow(),
    createdAt: new Date().toISOString(),
  }
  const { fake, storage, controller } = setup({
    'layout.main': { kind: 'value', value: savedLayout('welcome') },
    presets: { kind: 'value', value: [preset] },
  })
  await controller.start()
  windowOpensAfter(500)(fake)
  controller.openPanel('note')
  controller.applyPreset(preset.id)

  await controller.flush()
  expect(storage.keysWritten()).toEqual([])
  controller.dispose()
})

const brokenPresets = { presets: { kind: 'value' as const, value: [{ nope: true }] } }
const presetKeys = (storage: Memory) =>
  storage.keysWritten().filter((key) => key.startsWith('presets'))

test('unreadable presets are copied aside before any preset is written', async () => {
  let release!: () => void
  const copyAllowed = new Promise<void>((resolve) => (release = resolve))
  const context = setup(brokenPresets, {
    set: (key, value, memory) =>
      key === 'presets.unrestored'
        ? copyAllowed.then(() => memory.set(key, value))
        : memory.set(key, value),
    // The handler saves a preset, as an application that reacts to the notice might.
    onNotice: (notice) => {
      if (notice.kind === 'presets_restore_failed') context.controller.saveLayoutAsPreset('Mine')
    },
  })
  const started = context.controller.start()
  await vi.advanceTimersByTimeAsync(0)

  // The copy is still on its way: a preset saved now would replace the stored value first.
  context.controller.saveLayoutAsPreset('Early')
  expect(presetKeys(context.storage)).toEqual([])

  release()
  await started
  expect(presetKeys(context.storage)).toEqual(['presets.unrestored', 'presets'])
  expect(context.storage.read('presets.unrestored')).toEqual(brokenPresets.presets.value)
  expect(context.storage.read('presets')).toHaveLength(1)
  context.controller.dispose()
})

test('presets are never written when their copy could not be made', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const context = setup(brokenPresets, {
    onNotice: (notice) => {
      if (notice.kind === 'presets_restore_failed') context.controller.saveLayoutAsPreset('Mine')
    },
  })
  context.storage.failing.add('presets.unrestored')
  await context.controller.start()

  context.controller.saveLayoutAsPreset('Later')
  expect(presetKeys(context.storage)).toEqual([])
  expect(context.notices).toEqual([{ kind: 'presets_restore_failed', detail: 'invalid' }])
  log.mockRestore()
  context.controller.dispose()
})

const newerLayout = () => ({ ...savedLayout('welcome'), version: 99 })

test('starting twice starts once: one notice, one copy, and nothing left subscribed afterwards', async () => {
  const win = stubWindow()
  const reads: string[] = []
  const { fake, storage, notices, controller } = setup(
    { 'layout.main': { kind: 'value', value: newerLayout() } },
    { get: (key, memory) => (reads.push(key), memory.get(key)) },
  )

  await Promise.all([controller.start(), controller.start()])
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'newer_version' }])
  expect(storage.keysWritten()).toEqual(['layout.main.unrestored'])
  expect(reads.sort()).toEqual(['layout.main', 'presets'])
  expect(win.count('beforeunload')).toBe(1)

  controller.dispose()
  expect(fake.subscriptions()).toBe(0)
  expect(win.count('beforeunload')).toBe(0)
  vi.unstubAllGlobals()
})

test('disposing while the layout is being copied stops everything after the copy', async () => {
  let release!: () => void
  const copyAllowed = new Promise<void>((resolve) => (release = resolve))
  const { storage, notices, controller } = setup(
    { 'layout.main': { kind: 'value', value: newerLayout() }, ...brokenPresets },
    {
      set: (key, value, memory) =>
        key === 'layout.main.unrestored'
          ? copyAllowed.then(() => memory.set(key, value))
          : memory.set(key, value),
    },
  )
  const started = controller.start()
  await vi.advanceTimersByTimeAsync(0)
  controller.dispose()

  release()
  await started
  await vi.advanceTimersByTimeAsync(1_000)
  // The notice about the layout came before the copy; the one about the presets must not follow.
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'newer_version' }])
  expect(storage.keysWritten()).toEqual(['layout.main.unrestored'])
})

test('a controller that was disposed does not start: no reads, no subscriptions, no panels', async () => {
  const win = stubWindow()
  const reads: string[] = []
  const { fake, notices, controller } = setup(
    {},
    { get: (key, memory) => (reads.push(key), memory.get(key)) },
  )
  controller.dispose()

  await controller.start()
  expect(reads).toEqual([])
  expect(fake.subscriptions()).toBe(0)
  expect(fake.panels).toEqual([])
  expect(win.count('beforeunload')).toBe(0)
  expect(notices).toEqual([])
  vi.unstubAllGlobals()
})

test('a storage that throws instead of rejecting counts as unreadable', async () => {
  const { fake, notices, controller } = setup(
    {},
    {
      get: () => {
        throw new Error('no storage')
      },
    },
  )

  await expect(controller.start()).resolves.toBeUndefined()
  expect(types(fake)).toEqual(['welcome', 'server'])
  expect(notices).toEqual([
    { kind: 'layout_restore_failed', detail: 'unreadable' },
    { kind: 'presets_restore_failed', detail: 'unreadable' },
  ])
  controller.dispose()
})

test('a layout that dockview only half loads is cleared before the default one is built', async () => {
  const { fake, notices, controller } = setup({
    'layout.main': { kind: 'value', value: savedLayout('server') },
  })
  fake.failFromJSON = new Error('stopped halfway')
  fake.leaveHalfRestored = true

  await controller.start()
  expect(fake.panels.map((candidate) => candidate.id)).toEqual(['welcome', 'server'])
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'invalid' }])
  controller.dispose()
})

const savedPreset = (storage: Memory) => (storage.read('layout.main') as { preset: string }).preset
const userPreset = (layout: object) => ({
  id: crypto.randomUUID(),
  name: 'Mine',
  layout,
  createdAt: new Date().toISOString(),
})

test('a built-in layout applied while windows open is saved, and so is a reset', async () => {
  const { fake, storage, controller } = setup(withWindow())
  windowOpensAfter(500)(fake)
  await controller.start()

  controller.applyPreset('focus')
  await controller.flush()
  expect(savedPreset(storage)).toBe('focus')

  controller.resetLayout()
  await controller.flush()
  expect(savedPreset(storage)).toBe('standard')
  controller.dispose()
})

test('a saved layout without windows applied while windows open is saved', async () => {
  const preset = userPreset(savedLayout('welcome'))
  const { fake, storage, controller } = setup({
    ...withWindow(),
    presets: { kind: 'value', value: [preset] },
  })
  windowOpensAfter(500)(fake)
  await controller.start()

  controller.applyPreset(preset.id)
  await controller.flush()
  expect(savedPreset(storage)).toBe(preset.id)
  controller.dispose()
})

test('leaving the page after a layout without windows replaced the held one saves it', async () => {
  const win = stubWindow()
  const { fake, storage, controller } = setup(withWindow())
  windowOpensAfter(500)(fake)
  await controller.start()
  controller.applyPreset('focus')

  win.fire('beforeunload')
  await vi.advanceTimersByTimeAsync(0)
  expect(savedPreset(storage)).toBe('focus')
  controller.dispose()
  vi.unstubAllGlobals()
})

/** A saved layout with one panel in the grid and two in windows of their own. */
function savedWithTwoWindows() {
  const source = new FakeDockview()
  source.addPanel({ id: 'welcome', component: 'welcome' })
  const server = source.addPanel({
    id: 'server',
    component: 'server',
    position: { referencePanel: 'welcome', direction: 'right' },
  })
  const note = source.addPanel({
    id: 'note',
    component: 'note',
    position: { referencePanel: 'server', direction: 'right' },
  })
  source.openPopout({} as Document, server.group)
  source.openPopout({} as Document, note.group)
  return { version: 1, preset: 'standard', workspaceId: 'main', dockview: source.toJSON() }
}

test('a built-in layout applied before the windows open cancels them', async () => {
  const { fake, storage, controller } = setup({
    'layout.main': { kind: 'value', value: savedWithTwoWindows() },
  })
  windowOpensAfter(200)(fake)
  await controller.start()

  controller.applyPreset('focus')
  // Dockview's own clear() would leave the windows pending, and they would open over the new
  // layout; the fake fails on that when their time comes.
  await vi.advanceTimersByTimeAsync(2_000)
  await controller.flush()

  expect(fake.violations).toEqual([])
  expect(fake.popouts).toEqual([])
  expect(fake.toJSON()).not.toHaveProperty('popoutGroups')
  expect(fake.panels.map((candidate) => candidate.id)).toEqual(['welcome'])
  expect(savedPreset(storage)).toBe('focus')
  expect(savedPopouts(storage)).toBeUndefined()
  controller.dispose()
})

test('a wait for windows that was replaced cannot end the wait of the layout that replaced it', async () => {
  const next = userPreset(savedWithWindow())
  const { fake, storage, controller } = setup({
    ...withWindow(),
    presets: { kind: 'value', value: [next] },
  })
  windowOpensAfter(500)(fake)
  await controller.start()

  // Loading the next layout settles the old wait; it must not release the new one.
  controller.applyPreset(next.id)
  await vi.advanceTimersByTimeAsync(400)
  await controller.flush()
  expect(storage.keysWritten()).toEqual([])
  expect(fake.popouts).toHaveLength(0)

  await vi.advanceTimersByTimeAsync(100 + 300)
  expect(fake.popouts).toHaveLength(1)
  expect(savedPopouts(storage)).toHaveLength(1)
  expect(storage.writes.filter(([key]) => key === 'layout.main')).toHaveLength(1)
  controller.dispose()
})

test('a saved layout that dockview refuses while windows open does not cost the windows', async () => {
  const refused = userPreset(savedLayout('welcome'))
  const { fake, storage, notices, controller } = setup({
    ...withWindow(),
    presets: { kind: 'value', value: [refused] },
  })
  windowOpensAfter(500)(fake)
  await controller.start()

  fake.failNextFromJSON = new Error('refused')
  controller.applyPreset(refused.id)
  expect(notices).toEqual([{ kind: 'layout_restore_failed', detail: 'invalid' }])

  // The layout that comes back is the one that was loaded, windows included, not what dockview
  // could serialize while they were still opening.
  await vi.advanceTimersByTimeAsync(500 + 300)
  expect(fake.popouts).toHaveLength(1)
  expect(savedPopouts(storage)).toHaveLength(1)
  controller.dispose()
})
