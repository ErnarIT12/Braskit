import { Button } from '@braskit/ui'
import type { GitHubList, GitHubPage, GitHubReadResult } from '@braskit/contracts'
import { useTranslation } from 'react-i18next'
export function GitHubPageStatus({
  loading,
  result,
  list,
  page,
}: {
  loading: boolean
  result: GitHubReadResult | null | undefined
  list: GitHubList
  page: GitHubPage
}) {
  const { t } = useTranslation()
  return (
    <p role="status" className="text-muted">
      {loading
        ? t('panel.github.loading')
        : !result
          ? t('panel.github.start')
          : result.kind !== 'ready'
            ? t(`panel.github.error.${result.kind}`)
            : result.items.length === 0
              ? t(`panel.github.empty.${list}`)
              : t('panel.github.page', { page })}
    </p>
  )
}
export function GitHubPageNavigation({
  page,
  canNext,
  busy,
  select,
}: {
  page: GitHubPage
  canNext: boolean
  busy: boolean
  select(page: GitHubPage, source: HTMLButtonElement): void
}) {
  const { t } = useTranslation()
  const previous = page === 3 ? 2 : page === 2 ? 1 : null,
    next = page === 1 ? 2 : page === 2 ? 3 : null
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant="ghost"
        aria-disabled={busy || previous === null}
        className="aria-disabled:opacity-50"
        onClick={(event) => {
          if (!busy && previous) select(previous, event.currentTarget)
        }}
      >
        {t('panel.github.previous')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-disabled={!canNext || busy}
        className="aria-disabled:opacity-50"
        onClick={(event) => {
          if (!busy && canNext && next) select(next, event.currentTarget)
        }}
      >
        {t('panel.github.next')}
      </Button>
    </div>
  )
}
