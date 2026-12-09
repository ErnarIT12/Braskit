import { Button } from '@braskit/ui'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { UnavailableParams } from '../layout.ts'
import type { PanelApiLike } from './PanelHost.tsx'

/**
 * Stands in for a saved panel that this version cannot render. The layout keeps the original
 * type and params, so the panel comes back once its type is registered again.
 */
export function UnavailablePanel({
  params,
  api,
}: {
  params: unknown
  api: Pick<PanelApiLike, 'close'>
}): ReactElement {
  const { t } = useTranslation()
  const kept = UnavailableParams.safeParse(params).data
  const type = kept?.originalType ?? ''
  return (
    <div
      className="grid content-start justify-items-start gap-(--bk-space-3) p-(--bk-space-4) text-sm"
      data-testid="panel-unavailable"
      data-original-type={type}
    >
      <h2 className="font-semibold">{t('panel.unavailable.title')}</h2>
      {kept && (
        <p className="text-muted">
          {kept.reason === 'unknown_panel'
            ? t('panel.unavailable.unknownPanel', { type })
            : t('panel.unavailable.invalidParams', { type })}
        </p>
      )}
      <Button variant="secondary" onClick={() => api.close()}>
        {t('common.close')}
      </Button>
    </div>
  )
}
