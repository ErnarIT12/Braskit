import { Button } from '@braskit/ui'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { LocalFile, State } from './local-draft-state.ts'

export function LocalFileActions(props: {
  view: State
  file: LocalFile | null
  loading: boolean
  extras: ReactNode
  compare(): void
  download(button: HTMLButtonElement): void
  reset(): void
  closeFile(): void
  clear(): void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap gap-2">
      {props.file && !props.loading && (
        <>
          <Button type="button" size="sm" onClick={props.compare}>
            {t('panel.localFile.compare')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={(event) => props.download(event.currentTarget)}
          >
            {t('panel.localFile.download')}
          </Button>
          {props.extras}
          <Button type="button" size="sm" variant="secondary" onClick={props.reset}>
            {t('panel.localFile.reset')}
          </Button>
          {props.view.files.length > 1 && (
            <Button type="button" size="sm" variant="secondary" onClick={props.closeFile}>
              {t('panel.localFile.closeActive')}
            </Button>
          )}
        </>
      )}
      <Button type="button" size="sm" variant="secondary" onClick={props.clear}>
        {t(
          props.view.files.length > 1 || props.loading
            ? 'panel.localFile.clearAll'
            : 'panel.localFile.clear',
        )}
      </Button>
    </div>
  )
}
