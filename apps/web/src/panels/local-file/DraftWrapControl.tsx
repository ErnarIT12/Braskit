import { useTranslation } from 'react-i18next'

export function DraftWrapControl({
  draftId,
  wrap,
  change,
}: {
  draftId: string
  wrap: boolean
  change(control: HTMLInputElement): void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <label htmlFor={draftId}>{t('panel.localFile.draft')}</label>
      <label className="inline-flex min-h-6 items-center gap-1.5 text-xs text-muted">
        <input
          type="checkbox"
          checked={wrap}
          onChange={(event) => change(event.currentTarget)}
          className="size-4 shrink-0 accent-accent"
        />
        {t('panel.localFile.wrapLongLines')}
      </label>
    </div>
  )
}
export function draftWrapClass(wrap: boolean): string {
  const base =
    'min-w-0 resize-y rounded-(--bk-radius) border border-border bg-bg p-2 font-mono text-fg'
  return wrap ? base : `${base} whitespace-pre wrap-normal break-normal overflow-x-auto`
}
