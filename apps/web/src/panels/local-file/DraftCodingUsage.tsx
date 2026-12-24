import type { ClientSession } from '@braskit/client-core'
import { DraftCodingStageUsage, getDraftCodingUsageSupport } from '@braskit/contracts'
import { useTranslation } from 'react-i18next'

/** Older servers may reject this local-only capability probe; never retry or spend. */
export async function probeCodingUsage(client: ClientSession): Promise<boolean> {
  try {
    const result = await client.rpc.call(getDraftCodingUsageSupport, {})
    return getDraftCodingUsageSupport.result.safeParse(result).success
  } catch {
    return false
  }
}

/** A stage is measured only when this run explicitly negotiated the optional report. */
export function measuredCodingStage(reportUsage: boolean, value: unknown): DraftCodingStageUsage {
  if (reportUsage) {
    const report = DraftCodingStageUsage.safeParse(value)
    if (report.success) return report.data
  }
  return { kind: 'unavailable' }
}

export function DraftCodingUsage({
  first,
  second,
}: {
  first: DraftCodingStageUsage
  second: DraftCodingStageUsage | null
}) {
  const { t, i18n } = useTranslation()
  const labels = 'panel.localFile.coding.usage' as const
  const number = new Intl.NumberFormat(i18n.resolvedLanguage)
  const total: DraftCodingStageUsage =
    first.kind === 'reported' && second?.kind === 'reported'
      ? {
          kind: 'reported',
          inputTokens: first.inputTokens + second.inputTokens,
          outputTokens: first.outputTokens + second.outputTokens,
        }
      : { kind: 'unavailable' }
  function cell(stage: DraftCodingStageUsage | null, field: 'inputTokens' | 'outputTokens') {
    return stage?.kind === 'reported'
      ? number.format(stage[field])
      : t(stage ? `${labels}.unavailable` : `${labels}.pending`)
  }
  function row(label: string, stage: DraftCodingStageUsage | null) {
    return (
      <tr key={label} className="border-t border-border align-top">
        <th scope="row" className="p-1 text-left font-medium wrap-anywhere">
          {label}
        </th>
        {(['inputTokens', 'outputTokens'] as const).map((field) => (
          <td
            key={field}
            className={
              stage?.kind === 'reported'
                ? 'p-1 text-right tabular-nums wrap-anywhere'
                : 'p-1 text-right text-muted wrap-anywhere'
            }
          >
            {cell(stage, field)}
          </td>
        ))}
      </tr>
    )
  }
  return (
    <section
      aria-label={t(`${labels}.title`)}
      className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border bg-surface p-2"
    >
      <table aria-label={t(`${labels}.title`)} className="w-full table-fixed text-sm">
        <caption className="mb-2 text-left font-semibold wrap-anywhere">
          {t(`${labels}.title`)}
        </caption>
        <thead>
          <tr className="text-muted">
            <th scope="col" className="w-2/5 p-1 text-left font-medium wrap-anywhere">
              {t(`${labels}.stage`)}
            </th>
            <th scope="col" className="p-1 text-right font-medium wrap-anywhere">
              {t(`${labels}.input`)}
            </th>
            <th scope="col" className="p-1 text-right font-medium wrap-anywhere">
              {t(`${labels}.output`)}
            </th>
          </tr>
        </thead>
        <tbody>
          {row(t(`${labels}.first`), first)}
          {row(t(`${labels}.second`), second)}
          {row(t(`${labels}.total`), total)}
        </tbody>
      </table>
      <p className="text-xs text-muted wrap-anywhere">{t(`${labels}.disclosure`)}</p>
    </section>
  )
}
