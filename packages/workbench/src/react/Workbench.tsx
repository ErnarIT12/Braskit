import { DockviewReact, type IDockviewPanelProps } from 'dockview-react'
import { useMemo, type FunctionComponent, type ReactElement } from 'react'
import { UNAVAILABLE_PANEL } from '../layout.ts'
import type { PanelRegistry } from '../panels.ts'
import { PanelHost } from './PanelHost.tsx'
import { UnavailablePanel } from './UnavailablePanel.tsx'

export type WorkbenchProps = {
  registry: PanelRegistry
}

/** One dockview component per registered panel type, plus the placeholder for the rest. */
function panelComponents(
  registry: PanelRegistry,
): Record<string, FunctionComponent<IDockviewPanelProps>> {
  const registered = registry
    .list()
    .map((def): [string, FunctionComponent<IDockviewPanelProps>] => [
      def.type,
      (props) => <PanelHost def={def} api={props.api} params={props.params} />,
    ])
  return Object.fromEntries([
    ...registered,
    [
      UNAVAILABLE_PANEL,
      (props: IDockviewPanelProps) => <UnavailablePanel api={props.api} params={props.params} />,
    ],
  ])
}

export function Workbench({ registry }: WorkbenchProps): ReactElement {
  const components = useMemo(() => panelComponents(registry), [registry])
  return (
    <div className="size-full" data-testid="workbench">
      <DockviewReact components={components} onReady={() => {}} />
    </div>
  )
}
