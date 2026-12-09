import type { Timers } from '@braskit/contracts'
import type { TFunction } from '@braskit/i18n'
import type { DockviewApi } from 'dockview-react'
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { WorkbenchApi } from '../commands.ts'
import { LAYOUT_VERSION, sanitizeLayout, type LayoutEnvelope } from '../layout.ts'
import type { PanelRegistry } from '../panels.ts'
import { presetOrder, UserPreset, type BuiltinPreset } from '../presets.ts'
import { createDebouncedWriter, type ClientStorage } from '../storage.ts'
import { createDockviewLayoutBuilder } from './layout-builder.ts'
import { restoreLayout, restorePresets } from './restore.ts'

export type WorkbenchNotice = {
  kind: 'layout_restore_failed' | 'panels_unavailable' | 'presets_restore_failed'
  detail: string
}

export type WorkbenchController = WorkbenchApi & {
  userPresets: StoreApi<readonly UserPreset[]>
  /** Replaces the user presets and writes them. */
  setUserPresets(next: readonly UserPreset[]): void
  /** Restores the saved layout and presets, or builds the default layout. */
  start(): Promise<void>
  /** Writes a layout save that is still waiting for the delay to pass. */
  flush(): Promise<void>
  dispose(): void
}

export type ControllerDeps = {
  registry: PanelRegistry
  presets: readonly BuiltinPreset[]
  defaultPresetId: string
  storage: ClientStorage
  timers: Timers
  getT(): TFunction
  onNotice(notice: WorkbenchNotice): void
  ui: { openPalette(): void; openSavePresetDialog(): void }
}

const LAYOUT_SAVE_DELAY_MS = 300

function reportWriteError(what: string): (error: unknown) => void {
  return (error) => console.error(`Cannot save ${what}`, error)
}

export function createWorkbenchController(
  api: DockviewApi,
  deps: ControllerDeps,
): WorkbenchController {
  const builder = createDockviewLayoutBuilder(api, deps.registry, deps.getT)
  const layoutWriter = createDebouncedWriter(deps.storage, 'layout.main', {
    delayMs: LAYOUT_SAVE_DELAY_MS,
    timers: deps.timers,
    onError: reportWriteError('the layout'),
  })
  const presetsWriter = createDebouncedWriter(deps.storage, 'presets', {
    delayMs: 0,
    timers: deps.timers,
    onError: reportWriteError('the presets'),
  })
  const userPresets = createStore<readonly UserPreset[]>(() => [])
  let lastPreset: string | null = null
  let disposed = false
  // Saving stays off until the stored value has been read, and copied if it is to be replaced:
  // a failed copy or read leaves the stored layout as it is.
  let layoutWritable = false
  let presetsWritable = false
  let layoutSubscription: { dispose(): void } | undefined

  function envelope(): LayoutEnvelope {
    return {
      version: LAYOUT_VERSION,
      preset: lastPreset,
      workspaceId: 'main',
      dockview: api.toJSON(),
    }
  }
  function saveLayout(): void {
    if (layoutWritable && !disposed) layoutWriter.schedule(envelope())
  }

  function applyBuiltin(id: string): void {
    const preset = deps.presets.find((candidate) => candidate.id === id)
    if (!preset) throw new Error(`Unknown layout preset: ${id}`)
    api.clear()
    preset.build(builder)
    lastPreset = id
  }

  /** A value that cannot be read, however the storage fails, is reported as null. */
  async function read(key: string) {
    try {
      return await deps.storage.get(key)
    } catch {
      return null
    }
  }
  /** Keeps what was read next to the key that is about to be overwritten. */
  async function copyAside(key: string, value: unknown): Promise<boolean> {
    try {
      await deps.storage.set(key, value)
      return true
    } catch (error) {
      console.error(`Cannot keep a copy of ${key}`, error)
      return false
    }
  }

  let started: Promise<void> | undefined
  /** Runs once: later calls get the same promise, and a disposed controller does nothing. */
  function start(): Promise<void> {
    if (disposed) return Promise.resolve()
    started ??= restore()
    return started
  }

  async function restore(): Promise<void> {
    layoutSubscription = api.onDidLayoutChange(saveLayout)
    const [layoutRead, presetsRead] = await Promise.all([read('layout.main'), read('presets')])
    if (disposed) return

    // The presets go in first, so that panels created by the layout already see them.
    const presets = presetsRead ? restorePresets(presetsRead) : undefined
    if (presets) userPresets.setState(presets.presets, true)

    let layoutFailure: string | undefined
    // A layout that was restored is left as it is until the user changes it; only a default
    // layout that replaces the saved one is written at once.
    let defaultApplied = false
    if (!layoutRead) {
      layoutFailure = 'unreadable'
      applyBuiltin(deps.defaultPresetId)
      defaultApplied = true
    } else {
      const restored = restoreLayout(layoutRead, deps.registry)
      if (restored.kind === 'layout') {
        try {
          api.fromJSON(structuredClone(restored.layout.dockview))
          lastPreset = restored.layout.preset
          if (restored.unavailable.length > 0)
            deps.onNotice({
              kind: 'panels_unavailable',
              detail: [...new Set(restored.unavailable.map((panel) => panel.type))].join(', '),
            })
        } catch {
          layoutFailure = 'invalid'
          applyBuiltin(deps.defaultPresetId)
          defaultApplied = true
        }
      } else {
        if (restored.reason !== 'missing') layoutFailure = restored.reason
        applyBuiltin(deps.defaultPresetId)
        defaultApplied = true
      }
    }
    if (layoutFailure) deps.onNotice({ kind: 'layout_restore_failed', detail: layoutFailure })
    // A corrupt file has already been set aside by the storage; any other value that was read
    // and not used is copied here.
    layoutWritable =
      layoutRead !== null &&
      (!layoutFailure ||
        layoutRead.kind !== 'value' ||
        (await copyAside('layout.main.unrestored', layoutRead.value)))
    if (disposed) return

    if (presetsRead === null) {
      deps.onNotice({ kind: 'presets_restore_failed', detail: 'unreadable' })
    } else {
      // Presets may be written only once the copy of the stored value is safe, so the flag is set
      // after it, and the notice (whose handler may save a preset) comes after both.
      let writable = true
      if (presets?.failed) {
        if (presetsRead.kind === 'value')
          writable = await copyAside('presets.unrestored', presetsRead.value)
        if (disposed) return
        presetsWritable = writable
        deps.onNotice({
          kind: 'presets_restore_failed',
          detail: presetsRead.kind === 'corrupt' ? 'corrupt' : 'invalid',
        })
      }
      presetsWritable = writable
    }
    if (disposed) return
    if (defaultApplied) saveLayout()
  }

  function setUserPresets(next: readonly UserPreset[]): void {
    // Before the stored presets are read, or when they could not be kept, a write would replace them.
    if (!presetsWritable || disposed) return
    userPresets.setState(next, true)
    presetsWriter.schedule(next)
    void presetsWriter.flush().catch(reportWriteError('the presets'))
  }

  function applyPreset(id: string): void {
    if (deps.presets.some((preset) => preset.id === id)) {
      applyBuiltin(id)
      saveLayout()
      return
    }
    const saved = userPresets.getState().find((preset) => preset.id === id)
    if (!saved) return
    const { layout, unavailable } = sanitizeLayout(saved.layout, deps.registry)
    const previous = api.toJSON()
    try {
      api.fromJSON(structuredClone(layout.dockview))
    } catch {
      // Dockview empties itself when it refuses a layout, so the layout that was shown returns.
      api.clear()
      api.fromJSON(previous)
      deps.onNotice({ kind: 'layout_restore_failed', detail: 'invalid' })
      return
    }
    lastPreset = id
    if (unavailable.length > 0)
      deps.onNotice({
        kind: 'panels_unavailable',
        detail: [...new Set(unavailable.map((panel) => panel.type))].join(', '),
      })
    saveLayout()
  }

  function flush(): Promise<void> {
    return Promise.all([layoutWriter.flush(), presetsWriter.flush()]).then(() => undefined)
  }

  return {
    userPresets,
    start,
    flush,
    setUserPresets,
    dispose() {
      if (disposed) return
      disposed = true
      layoutSubscription?.dispose()
      void flush().catch(reportWriteError('the layout'))
    },
    openPalette: () => deps.ui.openPalette(),
    openSavePresetDialog: () => deps.ui.openSavePresetDialog(),
    openPanel(type, params) {
      const resolved = deps.registry.resolve(type, params ?? {})
      // Panels that need params cannot be opened without them, so there is nothing to do.
      if (!resolved.ok) return
      if (!resolved.def.multiInstance) {
        const open = api.panels.find((panel) => panel.api.component === type)
        if (open) {
          open.focus()
          return
        }
      }
      const reference = api.activeGroup?.activePanel
      const placement = resolved.def.defaultPlacement
      builder.addPanel({
        type,
        ...(params === undefined ? {} : { params }),
        ...(reference
          ? {
              position: {
                referencePanel: reference.id,
                direction:
                  placement === 'center' ? 'within' : placement === 'bottom' ? 'below' : placement,
              },
            }
          : {}),
      })
    },
    applyPreset,
    resetLayout: () => applyPreset(deps.defaultPresetId),
    applyPresetAt(index) {
      const entry = presetOrder(deps.presets, userPresets.getState())[index]
      if (entry) applyPreset(entry.id)
    },
    saveLayoutAsPreset(name) {
      const parsed = UserPreset.safeParse({
        id: crypto.randomUUID(),
        name,
        layout: envelope(),
        createdAt: new Date().toISOString(),
      })
      if (parsed.success) setUserPresets([...userPresets.getState(), parsed.data])
    },
    focusGroup(direction) {
      // Dockview steps through every group, so hidden and empty ones are stepped over.
      for (let step = 0; step < api.groups.length; step++) {
        if (direction === 'next') api.activateNext()
        else api.activatePrevious()
        const group = api.activeGroup
        if (group?.api.isVisible && group.activePanel) {
          group.activePanel.focus()
          return
        }
      }
    },
    popoutActiveGroup() {},
  }
}
