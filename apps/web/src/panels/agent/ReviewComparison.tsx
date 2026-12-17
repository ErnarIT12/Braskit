import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@braskit/ui'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  diffReview,
  reviewComparisonFits,
  REVIEW_COMPARE_LINE_LIMIT,
  REVIEW_COMPARE_TEXT_LIMIT,
  type ReviewDiffLine,
} from './compare-review.ts'

function CompareBody({ reply }: { reply: string }) {
  const { t } = useTranslation()
  const originalId = useId()
  const [original, setOriginal] = useState('')
  const [limit, setLimit] = useState(false)
  const [diff, setDiff] = useState<ReviewDiffLine[] | null>(null)
  const replyFits = reviewComparisonFits(reply)

  function reset() {
    setOriginal('')
    setLimit(false)
    setDiff(null)
  }

  function edit(value: string) {
    setDiff(null)
    if (!reviewComparisonFits(value)) {
      setLimit(true)
      return
    }
    setLimit(false)
    setOriginal(value)
  }

  return (
    <>
      <DialogTitle>{t('panel.agent.compare.title')}</DialogTitle>
      <DialogDescription>{t('panel.agent.compare.description')}</DialogDescription>
      {replyFits ? (
        <div className="grid gap-2">
          <label htmlFor={originalId}>{t('panel.agent.compare.original')}</label>
          <textarea
            id={originalId}
            className="min-h-24 w-full rounded-(--bk-radius) border border-border bg-bg p-2 text-fg"
            value={original}
            onChange={(event) => edit(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
      ) : null}
      {(limit || !replyFits) && (
        <p role="alert" className="text-error">
          {t('panel.agent.compare.limit', {
            text: REVIEW_COMPARE_TEXT_LIMIT,
            lines: REVIEW_COMPARE_LINE_LIMIT,
          })}
        </p>
      )}
      {diff &&
        (diff.every((line) => line.kind === 'same') ? (
          <p role="status">{t('panel.agent.compare.noChanges')}</p>
        ) : (
          <pre
            className="max-h-64 overflow-auto wrap-anywhere whitespace-pre-wrap rounded-(--bk-radius) border border-border bg-bg p-2 font-mono text-xs"
            data-testid="review-comparison-diff"
            aria-label={t('panel.agent.compare.title')}
          >
            {diff.map((line, index) => (
              <span
                key={index}
                className={
                  line.kind === 'added'
                    ? 'text-accent'
                    : line.kind === 'removed'
                      ? 'text-error'
                      : ''
                }
              >
                {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : '  '}
                {line.text}
                {'\n'}
              </span>
            ))}
          </pre>
        ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={!replyFits || !original || limit}
          onClick={() => setDiff(diffReview(original, reply))}
        >
          {t('panel.agent.compare.action')}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={reset}>
          {t('panel.agent.compare.reset')}
        </Button>
        <DialogClose asChild>
          <Button type="button" size="sm" variant="secondary">
            {t('panel.agent.compare.close')}
          </Button>
        </DialogClose>
      </div>
    </>
  )
}

export function ReviewComparison({ reply }: { reply: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="secondary" className="w-fit">
          {t('panel.agent.compare.title')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        {/* No Workbench params, external state, or retained original after close. */}
        {open && <CompareBody reply={reply} />}
      </DialogContent>
    </Dialog>
  )
}
