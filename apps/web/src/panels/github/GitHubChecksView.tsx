import { Button } from '@braskit/ui'
import { useTranslation } from 'react-i18next'
import type { ChecksView } from './use-github-checks.ts'
export function GitHubChecksView({ view, close }: { view: ChecksView; close(): void }) {
  const { t } = useTranslation(),
    { ticket, result } = view
  const label = t('panel.github.checks.title', { number: ticket.item.number })
  return (
    <section
      aria-label={label}
      className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{label}</h3>
        <Button type="button" size="sm" variant="secondary" onClick={close}>
          {t('panel.github.checks.close')}
        </Button>
      </div>
      <p className="text-muted">{t('panel.github.checks.disclosure')}</p>
      <p role="status">
        {!result
          ? t('panel.github.checks.loading')
          : result.kind === 'ready'
            ? result.total === 0
              ? t('panel.github.checks.empty')
              : t(result.capped ? 'panel.github.checks.partial' : 'panel.github.checks.shown', {
                  shown: result.items.length,
                  total: result.total,
                })
            : result.kind === 'staleHead' || result.kind === 'unverifiedPage'
              ? t(`panel.github.checks.${result.kind}`)
              : t(`panel.github.error.${result.kind}`)}
      </p>
      {result?.kind === 'ready' && (
        <>
          <p className="font-mono text-muted" dir="ltr">
            {t('panel.github.checks.head', { sha: result.headSha.slice(0, 12) })}
          </p>
          <ul className="grid min-w-0 gap-1">
            {result.items.map((item) => (
              <li
                key={item.id}
                className="grid min-w-0 gap-1 rounded-(--bk-radius) border border-border p-2"
              >
                <p className="font-medium wrap-anywhere" dir="auto">
                  {item.name}
                </p>
                <p>
                  {t(`panel.github.checks.status.${item.status}`)}
                  {item.conclusion !== null && (
                    <> · {t(`panel.github.checks.conclusion.${item.conclusion}`)}</>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
