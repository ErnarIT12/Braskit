import { cn } from '@braskit/ui'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection } from './providers.tsx'

const TONE = {
  open: 'bg-ok',
  connecting: 'bg-warn',
  reconnecting: 'bg-warn',
  incompatible: 'bg-error',
  unauthorized: 'bg-error',
  disposed: 'bg-muted',
} as const

/** The state of the connection and the version of the server, always in view. */
export function StatusBar(props: { onOpenServer(): void }): ReactElement {
  const { t } = useTranslation()
  const connection = useConnection()
  const version = connection.status === 'open' ? connection.server.version : null
  return (
    <footer
      className="flex h-(--bk-row-height) shrink-0 items-center gap-(--bk-space-4) border-t border-border bg-surface px-(--bk-space-3) text-xs"
      aria-label={t('shell.statusBar.label')}
    >
      <button
        type="button"
        className="flex items-center gap-(--bk-space-2) rounded-(--bk-radius) px-(--bk-space-2) hover:bg-surface-raised"
        data-testid="connection-status"
        data-status={connection.status}
        title={t('shell.statusBar.openServer')}
        onClick={props.onOpenServer}
      >
        <span className={cn('size-2 rounded-full', TONE[connection.status])} aria-hidden="true" />
        <span role="status">{t(`connection.${connection.status}`)}</span>
      </button>
      {version !== null && (
        <span className="font-mono text-muted" data-testid="server-version-label">
          {t('shell.statusBar.serverVersion', { version })}
        </span>
      )}
    </footer>
  )
}
