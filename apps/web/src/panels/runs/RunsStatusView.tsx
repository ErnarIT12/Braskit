import type { DraftCodingStatus, ParallelDraftCodingStatus } from '@braskit/contracts'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'

export type RunMode = 'single' | 'parallel'
export type RunsViewMode = RunMode | 'overview'
export type RunsView =
  | { kind: 'loading' | 'expired' | 'followStopped' | 'followExpired' }
  | DraftCodingStatus
  | ParallelDraftCodingStatus

const stages = ['begin', 'awaiting', 'propose'] as const

/** Only draw worker rows from the scope-checked positional server snapshot. */
export function RunsStatusView({
  mode,
  displayed,
  ready,
}: {
  mode: RunMode
  displayed: RunsView | null
  ready: boolean
}) {
  const { t } = useTranslation()
  const phase =
    ready && mode === 'single' && displayed?.kind === 'active' && 'phase' in displayed
      ? displayed.phase
      : null
  const workers =
    ready && mode === 'parallel' && displayed?.kind === 'active' && 'workers' in displayed
      ? displayed.workers
      : null
  const status = !ready
    ? 'scopeUnavailable'
    : displayed?.kind === 'active'
      ? (phase ?? (workers ? 'active' : 'unavailable'))
      : (displayed?.kind ?? 'initial')
  const statusText =
    status === 'active'
      ? t('panel.runs.parallel.active')
      : mode === 'parallel' && status === 'none'
        ? t('panel.runs.parallel.none')
        : status === 'followStopped' || status === 'followExpired'
          ? t(`panel.runs.${status}`)
          : t(`panel.runs.status.${status}`)
  return (
    <>
      {mode === 'single' && (
        <ol className="grid min-w-0 gap-2 border-l border-border pl-3">
          {stages.map((stage) => (
            <li
              key={stage}
              aria-current={phase === stage ? 'step' : undefined}
              className={
                phase === stage
                  ? 'font-semibold text-accent wrap-anywhere'
                  : 'text-sm text-muted wrap-anywhere'
              }
            >
              {t(`panel.runs.stage.${stage}`)}
            </li>
          ))}
        </ol>
      )}
      {mode === 'parallel' && workers && (
        <div className="grid min-w-0 gap-2">
          {workers.map((worker, index) => {
            const name = t(
              index === 0 ? 'panel.runs.parallel.workerA' : 'panel.runs.parallel.workerB',
            )
            return (
              <section
                key={index === 0 ? 'a' : 'b'}
                aria-label={name}
                className="grid min-w-0 gap-1 rounded-(--bk-radius) border border-border p-2"
              >
                <h4 className="font-semibold">{name}</h4>
                <p
                  role="status"
                  aria-label={t('panel.runs.parallel.workerStatus', { worker: name })}
                  className="text-sm wrap-anywhere"
                >
                  {t(`panel.runs.parallel.phase.${worker}`)}
                </p>
              </section>
            )
          })}
        </div>
      )}
      <p role="status" aria-label={t('panel.runs.statusLabel')} className="text-sm wrap-anywhere">
        {statusText}
      </p>
    </>
  )
}

export function RunsModePicker({
  mode,
  picker,
  changeMode,
}: {
  mode: RunsViewMode
  picker: RefObject<HTMLSelectElement | null>
  changeMode(source: HTMLSelectElement): void
}) {
  const { t } = useTranslation()
  return (
    <label className="grid min-w-0 gap-1 text-sm">
      {t('panel.runs.modeLabel')}
      <select
        ref={picker}
        value={mode}
        onChange={(event) => changeMode(event.currentTarget)}
        className="min-w-0 rounded-(--bk-radius) border border-border bg-bg p-1 text-fg"
      >
        <option value="single">{t('panel.runs.mode.single')}</option>
        <option value="parallel">{t('panel.runs.mode.parallel')}</option>
        <option value="overview">{t('panel.runs.mode.overview')}</option>
      </select>
    </label>
  )
}
