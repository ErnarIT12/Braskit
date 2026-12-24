import { useTranslation } from 'react-i18next'
import type { ReviewDiffLine } from '../agent/compare-review.ts'

export function DraftDiff({
  lines,
  rawChanged,
  untitled,
}: {
  lines: readonly ReviewDiffLine[]
  rawChanged: boolean
  untitled: boolean
}) {
  const { t } = useTranslation()
  if (lines.every((line) => line.kind === 'same')) {
    return (
      <p role="status">
        {t(
          untitled
            ? 'panel.localFile.untitled.empty'
            : rawChanged
              ? 'panel.localFile.lineEndingsChanged'
              : 'panel.localFile.noChanges',
        )}
      </p>
    )
  }
  return (
    <pre
      aria-label={t(untitled ? 'panel.localFile.untitled.compare' : 'panel.localFile.compare')}
      className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere border border-border p-2 font-mono"
      data-testid="local-file-diff"
    >
      {lines.map((line, index) => (
        <span
          key={index}
          className={
            line.kind === 'added' ? 'text-accent' : line.kind === 'removed' ? 'text-error' : ''
          }
        >
          {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : '  '}
          {line.text}
          {'\n'}
        </span>
      ))}
    </pre>
  )
}
