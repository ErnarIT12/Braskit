import { detectLanguage, LANGUAGES } from '@braskit/i18n'
import { useWorkbench } from '@braskit/workbench/react'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { ChoiceGroup } from './ChoiceGroup.tsx'

const CHOICES = ['system', ...LANGUAGES] as const

export function Language(): ReactElement {
  const { t, i18n } = useTranslation()
  const { settings } = useWorkbench()
  const { language } = useStore(settings)
  return (
    <section className="flex flex-col gap-(--bk-space-4)" aria-labelledby="settings-language">
      <h2 id="settings-language" className="text-base font-semibold">
        {t('panel.settings.language.title')}
      </h2>
      <ChoiceGroup
        name="language"
        legend={t('panel.settings.language.title')}
        hideLegend
        value={language ?? 'system'}
        choices={CHOICES.map((value) => ({ value, label: t(`language.${value}`) }))}
        onChange={(value) => {
          // "System" is stored as no language, so that it keeps following the system.
          const chosen = value === 'system' ? null : value
          settings.update({ language: chosen })
          void i18n.changeLanguage(chosen ?? detectLanguage(window.navigator.languages))
        }}
      />
    </section>
  )
}
