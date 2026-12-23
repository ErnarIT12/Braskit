import { Button } from '@braskit/ui'
import { useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { SHORTLIST_LIMIT, taskReference, type ShortlistedTask } from './shortlist.ts'

export function Shortlist({
  entries,
  remove,
  clear,
}: {
  entries: readonly ShortlistedTask[]
  remove(item: ShortlistedTask, source: HTMLButtonElement): boolean
  clear(source: HTMLButtonElement): boolean
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  function focusHeading() {
    if (heading.current?.isConnected) heading.current.focus()
  }

  return (
    <section aria-labelledby={headingId} className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} ref={heading} tabIndex={-1} className="font-semibold">
          {t('panel.github.shortlist.title')}
        </h2>
        <span aria-live="polite" className="text-xs text-muted">
          {t('panel.github.shortlist.count', { selected: entries.length, max: SHORTLIST_LIMIT })}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={entries.length === 0}
          onClick={(event) => {
            if (clear(event.currentTarget)) focusHeading()
          }}
        >
          {t('panel.github.shortlist.clear')}
        </Button>
      </div>
      <p className="text-xs text-muted">{t('panel.github.shortlist.hint')}</p>
      {entries.length === 0 ? (
        <p className="text-muted">{t('panel.github.shortlist.empty')}</p>
      ) : (
        <ul aria-label={t('panel.github.shortlist.title')} className="divide-y divide-border">
          {entries.map((entry) => {
            const reference = taskReference(entry)
            const kind = t(`panel.github.shortlist.kind.${entry.list}`)
            return (
              <li key={entry.list + ':' + reference} className="space-y-1 py-2">
                <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
                  <span dir="ltr" className="min-w-0 flex-1 select-text wrap-anywhere font-mono">
                    {reference}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={t('panel.github.shortlist.removeItem', { kind, reference })}
                    onClick={(event) => {
                      if (remove(entry, event.currentTarget)) focusHeading()
                    }}
                  >
                    {t('panel.github.shortlist.remove')}
                  </Button>
                </div>
                <p dir="auto" className="select-text wrap-anywhere">
                  {entry.title}
                </p>
                <p className="text-xs text-muted">
                  {kind} ·{' '}
                  {t('panel.github.shortlist.snapshotState', {
                    state: t(`panel.github.state.${entry.state}`),
                  })}
                </p>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
