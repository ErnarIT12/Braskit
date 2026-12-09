import { DockviewReact, type IDockviewPanelProps } from 'dockview-react'
import { useMemo, type FunctionComponent, type ReactElement } from 'react'
import type { PanelRegistry } from '../panels.ts'
import { PanelHost } from './PanelHost.tsx'

export type WorkbenchProps = {
  registry: PanelRegistry
}

/** One dockview component per registered panel type. */
function panelComponents(
  registry: PanelRegistry,
): Record<string, FunctionComponent<IDockviewPanelProps>> {
  return Object.fromEntries(
    registry
      .list()
      .map((def) => [
        def.type,
        (props: IDockviewPanelProps) => (
          <PanelHost def={def} api={props.api} params={props.params} />
        ),
      ]),
  )
}

export function Workbench({ registry }: WorkbenchProps): ReactElement {
  const components = useMemo(() => panelComponents(registry), [registry])
  return (
    <div className="size-full" data-testid="workbench">
      <DockviewReact components={components} onReady={() => {}} />
    </div>
  )
}
