import { Button } from '@braskit/ui'
import { useTranslation } from 'react-i18next'

export function RunsWorkspaceSwitch({
  current,
  enabled,
  number,
  name,
  open,
}: {
  current: boolean
  enabled: boolean
  number: number
  name: string
  open(source: HTMLButtonElement): void
}) {
  const { t } = useTranslation()
  if (current)
    return <p className="text-xs text-muted">{t('panel.runs.overview.currentWorkbench')}</p>
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere"
      disabled={!enabled}
      aria-label={t('panel.runs.overview.switchNamed', { number, name })}
      onClick={(event) => open(event.currentTarget)}
    >
      {t('panel.runs.overview.switchWorkbench')}
    </Button>
  )
}
