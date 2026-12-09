import type { ReactElement } from 'react'
import { Appearance } from './Appearance.tsx'
import { Language } from './Language.tsx'
import { Layouts } from './Layouts.tsx'
import { Shortcuts } from './Shortcuts.tsx'

export function SettingsPanel(): ReactElement {
  return (
    <div
      className="flex h-full flex-col gap-(--bk-space-6) overflow-auto p-(--bk-space-5)"
      data-testid="panel-settings"
    >
      <Appearance />
      <Language />
      <Shortcuts />
      <Layouts />
    </div>
  )
}
