import type { TFunction } from '@braskit/i18n'
import type { DockviewApi } from 'dockview-react'
import type { PanelRegistry } from '../panels.ts'
import type { LayoutBuilder } from '../presets.ts'

/** The id for a new panel of the type: the type itself while it is free, then type-2, type-3. */
export function freePanelId(api: Pick<DockviewApi, 'getPanel'>, type: string): string {
  let id = type
  for (let n = 2; api.getPanel(id); n++) id = `${type}-${n}`
  return id
}

/**
 * Lets a preset describe its panels without knowing about dockview. A panel the registry cannot
 * resolve is a mistake in the preset, so it throws instead of leaving a half-built layout quiet.
 */
export function createDockviewLayoutBuilder(
  api: DockviewApi,
  registry: PanelRegistry,
  getT: () => TFunction,
): LayoutBuilder {
  return {
    addPanel({ type, params, position }) {
      const resolved = registry.resolve(type, params ?? {})
      if (!resolved.ok) throw new Error(`Cannot add panel "${type}": ${resolved.reason}`)
      const id = freePanelId(api, type)
      api.addPanel({
        id,
        component: type,
        title: resolved.def.title(getT()),
        ...(params === undefined ? {} : { params: params as object }),
        ...(position ? { position } : {}),
      })
      return id
    },
  }
}
