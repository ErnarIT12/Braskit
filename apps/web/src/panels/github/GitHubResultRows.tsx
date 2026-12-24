import type { GitHubItem } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { isShortlisted, SHORTLIST_LIMIT, type ShortlistedTask, type View } from './shortlist.ts'

export function GitHubResultRows({
  page,
  selected,
  root,
  gesture,
  showChecks,
  checksDisabled,
  add,
  check,
}: {
  page: View
  selected: readonly ShortlistedTask[]
  root: RefObject<HTMLUListElement | null>
  gesture: number
  showChecks: boolean
  checksDisabled: boolean
  add(item: GitHubItem, source: HTMLButtonElement): void
  check(item: GitHubItem, source: HTMLButtonElement): void
}) {
  const { t } = useTranslation()
  if (page.result?.kind !== 'ready') return null
  return (
    <ul
      ref={root}
      aria-label={t(`panel.github.${page.query.list}`)}
      className="divide-y divide-border"
    >
      {page.result.items.map((item) => {
        const pinned = isShortlisted(selected, page.query, item),
          kind = t(`panel.github.shortlist.kind.${page.query.list}`)
        return (
          <li
            key={item.number}
            data-pr-number={item.number}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2"
          >
            <span className="font-mono text-muted">#{item.number}</span>
            <span className="min-w-0 flex-1" dir="auto">
              {item.title}
            </span>
            <span className="text-muted">{t(`panel.github.state.${item.state}`)}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={pinned || selected.length >= SHORTLIST_LIMIT}
              aria-label={t(
                pinned ? 'panel.github.shortlist.addedItem' : 'panel.github.shortlist.addItem',
                { kind, number: item.number },
              )}
              onClick={(event) => add(item, event.currentTarget)}
            >
              {t(pinned ? 'panel.github.shortlist.added' : 'panel.github.shortlist.add')}
            </Button>
            {showChecks &&
              page.query.list === 'pulls' &&
              item.state === 'open' &&
              item.checksAvailable === true &&
              page.pageRequestId && (
                <Button
                  key={`checks:${gesture}:${page.pageRequestId}:${item.number}`}
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={checksDisabled}
                  onClick={(event) => check(item, event.currentTarget)}
                >
                  {t('panel.github.checks.open', { number: item.number })}
                </Button>
              )}
          </li>
        )
      })}
    </ul>
  )
}
