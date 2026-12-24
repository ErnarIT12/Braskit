import { useTranslation } from 'react-i18next'

export function DraftCodingTextPreview({
  kind,
  text,
}: {
  kind: 'selected' | 'old' | 'next'
  text: string
}) {
  const { t } = useTranslation()
  const labels = 'panel.localFile.coding' as const
  return (
    <>
      <pre
        role="region"
        tabIndex={0}
        aria-label={t(`${labels}.${kind}`)}
        className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-(--bk-radius) border border-border p-2 font-mono text-sm"
      >
        {text}
      </pre>
      <details>
        <summary>{t(`${labels}.escaped`)}</summary>
        <pre className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere font-mono text-sm">
          {JSON.stringify(text)}
        </pre>
      </details>
    </>
  )
}

export function DraftCodingProposalPreview({
  name,
  oldText,
  newText,
}: {
  name: string
  oldText: string
  newText: string
}) {
  const { t } = useTranslation()
  return (
    <>
      <p className="wrap-anywhere">{t('panel.localFile.coding.target', { name })}</p>
      <div className="min-w-0">
        <DraftCodingTextPreview kind="old" text={oldText} />
      </div>
      <div className="min-w-0">
        <DraftCodingTextPreview kind="next" text={newText} />
      </div>
    </>
  )
}
