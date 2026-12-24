import { Button } from '@braskit/ui'
import { useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  isPlanningStage,
  PLANNING_STAGES,
  taskReference,
  type PlanningStage,
  type ShortlistedTask,
} from './shortlist.ts'

type Props = {
  entries: readonly ShortlistedTask[]
  canPlan: boolean
  move(item: ShortlistedTask, stage: PlanningStage, source: HTMLSelectElement): boolean
  remove(item: ShortlistedTask, source: HTMLButtonElement): boolean
}

/** Local workflow lanes; remote state is always the original, immutable selected snapshot. */
export function GitHubPlanningBoard({ entries, canPlan, move, remove }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const root = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const visibleSource = (source: HTMLElement) =>
    root.current?.isConnected === true && source.isConnected && root.current.contains(source)
  function focusHeading() {
    if (heading.current?.isConnected) heading.current.focus()
  }
  return (
    <section ref={root} aria-labelledby={`${id}-heading`} className="@container min-w-0 space-y-2">
      <h3 id={`${id}-heading`} ref={heading} tabIndex={-1} className="font-semibold">
        {t('panel.github.shortlist.board.title')}
      </h3>
      <p className="text-xs text-muted">{t('panel.github.shortlist.board.hint')}</p>
      {!canPlan && (
        <p className="text-xs text-muted">{t('panel.github.shortlist.board.unavailable')}</p>
      )}
      <div className="grid min-w-0 grid-cols-1 gap-2 @lg:grid-cols-2 @3xl:grid-cols-3">
        {PLANNING_STAGES.map((stage) => {
          const rows = entries.filter((entry) => entry.stage === stage)
          const label = `${id}-${stage}`
          return (
            <section
              key={stage}
              aria-labelledby={label}
              className="min-w-0 rounded-(--bk-radius) border border-border bg-bg p-2"
            >
              <div className="mb-2 flex flex-wrap items-start justify-between gap-1">
                <h4 id={label} className="font-medium">
                  {t(`panel.github.shortlist.board.stage.${stage}`)}
                </h4>
                <span className="text-xs text-muted">
                  {t('panel.github.shortlist.board.count', { count: rows.length })}
                </span>
              </div>
              {rows.length === 0 ? (
                <p className="text-xs text-muted">{t('panel.github.shortlist.board.empty')}</p>
              ) : (
                <ul className="grid min-w-0 gap-2" aria-labelledby={label}>
                  {rows.map((entry) => {
                    const reference = taskReference(entry)
                    const kind = t(`panel.github.shortlist.kind.${entry.list}`)
                    return (
                      <li
                        key={entry.list + ':' + reference}
                        className="min-w-0 space-y-2 rounded-(--bk-radius) border border-border bg-surface p-2"
                      >
                        <p
                          dir="ltr"
                          className="select-text wrap-anywhere font-mono text-xs text-muted"
                        >
                          {reference}
                        </p>
                        <p dir="auto" className="select-text wrap-anywhere font-medium">
                          {entry.title}
                        </p>
                        <p className="text-xs text-muted">
                          {kind} ·{' '}
                          {t('panel.github.shortlist.snapshotState', {
                            state: t(`panel.github.state.${entry.state}`),
                          })}
                        </p>
                        <label className="grid min-w-0 gap-1 text-xs">
                          <span>{t('panel.github.shortlist.board.localStage')}</span>
                          <select
                            aria-label={t('panel.github.shortlist.board.move', { kind, reference })}
                            className="w-full min-w-0 rounded-(--bk-radius) border border-border bg-surface p-1 text-sm"
                            value={entry.stage}
                            disabled={!canPlan}
                            onChange={(event) => {
                              const source = event.currentTarget
                              const next = source.value
                              if (
                                visibleSource(source) &&
                                isPlanningStage(next) &&
                                move(entry, next, source)
                              )
                                focusHeading()
                            }}
                          >
                            {PLANNING_STAGES.map((option) => (
                              <option key={option} value={option}>
                                {t(`panel.github.shortlist.board.stage.${option}`)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={!canPlan}
                          aria-label={t('panel.github.shortlist.removeItem', { kind, reference })}
                          onClick={(event) => {
                            if (
                              visibleSource(event.currentTarget) &&
                              remove(entry, event.currentTarget)
                            )
                              focusHeading()
                          }}
                        >
                          {t('panel.github.shortlist.remove')}
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )
        })}
      </div>
    </section>
  )
}
