import type { PanelHostApi } from '@braskit/workbench'
import type { ReactElement } from 'react'
import { Appearance } from './Appearance.tsx'
import { Connections } from './Connections.tsx'
import { Language } from './Language.tsx'
import { Layouts } from './Layouts.tsx'
import { Shortcuts } from './Shortcuts.tsx'
import { UsageLimits } from './UsageLimits.tsx'

export function SettingsPanel({ api }: { api: PanelHostApi }): ReactElement {
  return (
    <div
      className="flex h-full flex-col gap-(--bk-space-6) overflow-auto p-(--bk-space-5)"
      data-testid="panel-settings"
    >
      <Connections location={api.windowLocation} visibility={api.panelVisibility} />
      <UsageLimits host={api} />
      <Appearance />
      <Language />
      <Shortcuts />
      <Layouts />
    </div>
  )
}
