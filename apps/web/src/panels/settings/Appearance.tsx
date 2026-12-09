import { useWorkbench } from '@braskit/workbench/react'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { ChoiceGroup } from './ChoiceGroup.tsx'

const THEMES = ['system', 'dark', 'light'] as const
const DENSITIES = ['comfortable', 'compact'] as const

export function Appearance(): ReactElement {
  const { t } = useTranslation()
  const { settings } = useWorkbench()
  const { theme, density } = useStore(settings)
  return (
    <section className="flex flex-col gap-(--bk-space-4)" aria-labelledby="settings-appearance">
      <h2 id="settings-appearance" className="text-base font-semibold">
        {t('panel.settings.appearance.title')}
      </h2>
      <ChoiceGroup
        name="theme"
        legend={t('panel.settings.appearance.theme')}
        value={theme}
        choices={THEMES.map((value) => ({ value, label: t(`theme.${value}`) }))}
        onChange={(value) => settings.update({ theme: value })}
      />
      <ChoiceGroup
        name="density"
        legend={t('panel.settings.appearance.density')}
        value={density}
        choices={DENSITIES.map((value) => ({ value, label: t(`density.${value}`) }))}
        onChange={(value) => settings.update({ density: value })}
      />
    </section>
  )
}
