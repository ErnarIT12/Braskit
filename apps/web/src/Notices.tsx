import { Button } from '@braskit/ui'
import type { TFunction } from '@braskit/i18n'
import type { WorkbenchNotice } from '@braskit/workbench/react'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

export type AppNotice = WorkbenchNotice | { kind: 'settings_restore_failed'; detail: string }

const REASONS = [
  'corrupt',
  'not_an_object',
  'newer_version',
  'invalid',
  'migration_failed',
  'unreadable',
] as const

/**
 * The reason, in the language of the interface. The details of most notices are codes, which
 * are translated; for unavailable panels they are panel types, which are shown as they are.
 */
function detailOf(notice: AppNotice, t: TFunction): string | null {
  if (notice.kind === 'panels_unavailable') return notice.detail || null
  const reason = REASONS.find((code) => code === notice.detail)
  return reason ? t(`shell.notice.reason.${reason}`) : null
}

/** Things that went wrong while starting, above the status bar until the user dismisses them. */
export function Notices(props: {
  notices: readonly AppNotice[]
  onDismiss(notice: AppNotice): void
}): ReactElement | null {
  const { t } = useTranslation()
  if (props.notices.length === 0) return null
  return (
    <div className="flex shrink-0 flex-col border-t border-border bg-surface">
      {props.notices.map((notice, index) => (
        <div
          key={`${index}:${notice.kind}`}
          role="status"
          className="flex items-center gap-(--bk-space-3) border-b border-border px-(--bk-space-3) py-(--bk-space-2) text-sm"
          data-testid="notice"
          data-kind={notice.kind}
        >
          <span className="size-2 shrink-0 rounded-full bg-warn" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            {t(`shell.notice.${notice.kind}`)}
            {detailOf(notice, t) ? (
              <span className="block text-xs text-muted">{detailOf(notice, t)}</span>
            ) : null}
          </p>
          <Button variant="ghost" size="sm" onClick={() => props.onDismiss(notice)}>
            {t('shell.notice.dismiss')}
          </Button>
        </div>
      ))}
    </div>
  )
}
