import { Button } from '@braskit/ui'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GitHubPlanningBoard } from './GitHubPlanningBoard.tsx'
import { useTaskReviewHandoff, type TaskReviewSource } from './task-review-handoff.tsx'
import {
  SHORTLIST_LIMIT,
  taskReference,
  type PlanningStage,
  type ShortlistedTask,
} from './shortlist.ts'

export function Shortlist({
  entries,
  gestureKey,
  canPlan,
  reviewSource,
  move,
  remove,
  clear,
}: {
  entries: readonly ShortlistedTask[]
  gestureKey: number
  canPlan: boolean
  reviewSource: TaskReviewSource
  move(
    origin: readonly ShortlistedTask[],
    item: ShortlistedTask,
    stage: PlanningStage,
    source: HTMLSelectElement,
    permitsMode: () => boolean,
  ): boolean
  remove(item: ShortlistedTask, source: HTMLButtonElement, permitsBoard?: () => boolean): boolean
  clear(source: HTMLButtonElement, permitsBoard?: () => boolean): boolean
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const root = useRef<HTMLElement>(null)
  const [mode, setMode] = useState<{ kind: 'list' | 'board' }>(() => ({ kind: 'list' }))
  const liveMode = useRef<typeof mode | null>(mode)
  useLayoutEffect(() => {
    liveMode.current = mode
    return () => {
      liveMode.current = null
    }
  }, [mode])
  function inMode(source: HTMLElement) {
    return (
      liveMode.current === mode &&
      source.isConnected &&
      root.current?.isConnected === true &&
      root.current.contains(source)
    )
  }
  const review = useTaskReviewHandoff({
    root,
    location: reviewSource.location,
    entries,
    gestureKey,
    modeToken: mode,
    isList: mode.kind === 'list',
    canPlan: canPlan && reviewSource.idle,
    sourcePermit: (origin, entry, button) =>
      mode.kind === 'list' && reviewSource.permits(origin, entry, button, () => inMode(button)),
  })
  function choose(kind: typeof mode.kind, source: HTMLButtonElement) {
    if (!inMode(source) || kind === mode.kind) return
    const next = { kind }
    liveMode.current = next
    setMode(next)
  }
  function focusHeading() {
    if (heading.current?.isConnected) heading.current.focus()
  }

  return (
    <section
      ref={root}
      aria-labelledby={headingId}
      className="space-y-2 border-t border-border pt-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} ref={heading} tabIndex={-1} className="font-semibold">
          {t('panel.github.shortlist.title')}
        </h2>
        <span aria-live="polite" className="text-xs text-muted">
          {t('panel.github.shortlist.count', { selected: entries.length, max: SHORTLIST_LIMIT })}
        </span>
        <Button
          key={mode.kind === 'board' ? 'board-clear:' + gestureKey : 'list-clear'}
          type="button"
          variant="ghost"
          size="sm"
          disabled={entries.length === 0 || (mode.kind === 'board' && !canPlan)}
          onClick={(event) => {
            const source = event.currentTarget
            if (
              inMode(source) &&
              clear(source, mode.kind === 'board' ? () => inMode(source) : undefined)
            )
              focusHeading()
          }}
        >
          {t('panel.github.shortlist.clear')}
        </Button>
      </div>
      <p className="text-xs text-muted">{t('panel.github.shortlist.hint')}</p>
      {mode.kind === 'list' && entries.length > 0 && (
        <p className="text-xs text-muted">{t('panel.github.shortlist.handoff.hint')}</p>
      )}
      <div
        role="group"
        aria-label={t('panel.github.shortlist.board.views')}
        className="flex flex-wrap gap-1"
      >
        <Button
          type="button"
          variant={mode.kind === 'list' ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={mode.kind === 'list'}
          onClick={(event) => choose('list', event.currentTarget)}
        >
          {t('panel.github.shortlist.board.listView')}
        </Button>
        <Button
          type="button"
          variant={mode.kind === 'board' ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={mode.kind === 'board'}
          onClick={(event) => choose('board', event.currentTarget)}
        >
          {t('panel.github.shortlist.board.boardView')}
        </Button>
      </div>
      {mode.kind === 'board' ? (
        // Replace native board controls when their render grant retires; a late native event
        // on an old select/button must not acquire the next grant after a committed roundtrip.
        <GitHubPlanningBoard
          key={gestureKey}
          entries={entries}
          canPlan={canPlan}
          move={(item, stage, source) =>
            inMode(source) && move(entries, item, stage, source, () => inMode(source))
          }
          remove={(item, source) => inMode(source) && remove(item, source, () => inMode(source))}
        />
      ) : entries.length === 0 ? (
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
                  {review.action(entry)}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={t('panel.github.shortlist.removeItem', { kind, reference })}
                    onClick={(event) => {
                      if (inMode(event.currentTarget) && remove(entry, event.currentTarget))
                        focusHeading()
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
      {review.details}
    </section>
  )
}
