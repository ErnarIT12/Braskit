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

export function OpenFileSelector({
  id,
  files,
  file,
  choose,
}: {
  id: string
  files: readonly LocalFile[]
  file: LocalFile
  choose(index: number): void
}) {
  const { t } = useTranslation()
  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={id}>{t('panel.localFile.openFiles')}</label>
      <select
        id={id}
        value={file.id}
        className="max-w-full rounded-(--bk-radius) border border-border bg-bg p-1 text-fg"
        onChange={(event) => choose(event.currentTarget.selectedIndex)}
      >
        {files.map((f, i) => (
          <option key={f.id} value={f.id} dir="auto">
            {i + 1}. {f.name}
            {f.draft !== f.original ? ' · ' + t('panel.localFile.modified') : ''}
          </option>
        ))}
      </select>
    </div>
  )
}
