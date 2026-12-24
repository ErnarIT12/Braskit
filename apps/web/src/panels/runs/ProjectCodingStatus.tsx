import type { CodingProjectOverviewRow } from '@braskit/contracts'
import { useTranslation } from 'react-i18next'
const labels = 'panel.runs.overview' as const

export function ProjectCodingStatus({ row }: { row: CodingProjectOverviewRow | undefined }) {
  const { t } = useTranslation()
  if (!row || row.kind !== 'reported') {
    return (
      <p className="text-sm text-muted">
        {t(row ? `${labels}.rowUnavailable` : `${labels}.unchecked`)}
      </p>
    )
  }
  const single = row.single
  const parallel = row.parallel
  const singleText =
    single.kind === 'active'
      ? t(`panel.runs.status.${single.phase}`)
      : single.kind === 'none'
        ? t(`${labels}.none`)
        : t(`panel.runs.status.${single.kind}`)
  return (
    <dl className="grid min-w-0 gap-2 text-sm">
      <div>
        <dt className="font-medium">{t(`${labels}.single`)}</dt>
        <dd className="wrap-anywhere">{singleText}</dd>
      </div>
      <div>
        <dt className="font-medium">{t(`${labels}.parallel`)}</dt>
        <dd className="wrap-anywhere">
          {parallel.kind === 'active' ? (
            <ul className="grid gap-1">
              {parallel.workers.map((phase, index) => (
                <li key={index === 0 ? 'a' : 'b'}>
                  {t(index === 0 ? 'panel.runs.parallel.workerA' : 'panel.runs.parallel.workerB')}:{' '}
                  {t(`panel.runs.parallel.phase.${phase}`)}
                </li>
              ))}
            </ul>
          ) : (
            t(parallel.kind === 'none' ? `${labels}.nonePair` : 'panel.runs.status.unavailable')
          )}
        </dd>
      </div>
    </dl>
  )
}
