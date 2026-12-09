import type { DockviewPanelApi } from 'dockview-react'
import { useMemo, type ReactElement } from 'react'
import type { AnyPanelDef, PanelHostApi } from '../panels.ts'

/** The part of the dockview panel api that a hosted panel depends on. */
export type PanelApiLike = Pick<
  DockviewPanelApi,
  'id' | 'title' | 'setTitle' | 'close' | 'updateParameters' | 'onWillFocus'
>

export type PanelHostProps = { def: AnyPanelDef; api: PanelApiLike; params: unknown }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Renders a registered panel inside a dockview panel. */
export function PanelHost({ def, api, params }: PanelHostProps): ReactElement {
  const hostApi = useMemo<PanelHostApi>(
    () => ({
      setTitle: (title) => api.setTitle(title),
      close: () => api.close(),
      updateParams(next) {
        if (isRecord(next)) api.updateParameters(next)
      },
    }),
    [api],
  )
  // Dockview passes {} to a panel that was saved without params.
  const parsed = useMemo(() => def.params.parse(params ?? {}), [def, params])
  const Component = def.component
  return (
    <div className="size-full overflow-auto" data-panel-type={def.type}>
      <Component params={parsed} panelId={api.id} api={hostApi} />
    </div>
  )
}
