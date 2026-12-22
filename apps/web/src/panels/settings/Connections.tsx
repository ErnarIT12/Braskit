import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useReviewConfiguration } from '../../providers.tsx'

export function Connections(): ReactElement {
  const { t } = useTranslation()
  const review = useReviewConfiguration()
  return (
    <section className="flex flex-col gap-(--bk-space-2)" aria-labelledby="settings-connections">
      <h2 id="settings-connections" className="text-base font-semibold">
        {t('panel.settings.connections.title')}
      </h2>
      <dl className="flex flex-wrap gap-x-3 gap-y-1">
        <dt>{t('panel.agent.provider')}</dt>
        <dd role="status" className="text-muted">
          {t(`panel.settings.connections.state.${review}`)}
        </dd>
      </dl>
      <p className="text-sm text-muted">{t('panel.settings.connections.description')}</p>
    </section>
  )
}
