import type { PanelWindowLocation, PanelVisibility } from '@braskit/workbench'
import { useReviewSendOrigin } from '../../review-send-origin.ts'
import { useCallback, useContext, useId, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { DraftCodingConnection } from './DraftCodingConnection.tsx'
import {
  ConnectionsShortcutContext,
  useReviewConfiguration,
  useReviewSending,
} from '../../providers.tsx'

export function Connections({
  location,
  visibility,
}: {
  location?: PanelWindowLocation | undefined
  visibility?: PanelVisibility | undefined
} = {}): ReactElement {
  const { t } = useTranslation()
  const review = useReviewConfiguration()
  const { control, snapshot } = useReviewSending()
  const helpId = useId()
  const origin = useReviewSendOrigin(location)
  const shortcut = useContext(ConnectionsShortcutContext)
  const heading = useCallback(
    (node: HTMLHeadingElement | null) => {
      if (!node || !shortcut) return
      return shortcut.bind(() => {
        if (node.isConnected) node.focus()
      })
    },
    [shortcut],
  )
  return (
    <section className="flex flex-col gap-(--bk-space-2)" aria-labelledby="settings-connections">
      <h2 ref={heading} tabIndex={-1} id="settings-connections" className="text-base font-semibold">
        {t('panel.settings.connections.title')}
      </h2>
      <dl className="flex flex-wrap gap-x-3 gap-y-1">
        <dt>{t('panel.agent.provider')}</dt>
        <dd role="status" aria-label={t('panel.agent.provider')} className="text-muted">
          {t(`panel.settings.connections.state.${review}`)}
        </dd>
      </dl>
      <p className="text-sm text-muted">{t('panel.settings.connections.description')}</p>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={snapshot.paused}
          disabled={origin.outside}
          aria-describedby={helpId}
          onChange={(event) => {
            if (
              control.snapshot() === snapshot &&
              event.currentTarget.isConnected &&
              origin.permits() &&
              event.currentTarget.ownerDocument === window.document
            )
              control.setPaused(event.currentTarget.checked)
          }}
        />
        {t('panel.settings.connections.pause')}
      </label>
      {origin.outside && (
        <p className="text-sm text-muted">{t('panel.settings.connections.dockedControl')}</p>
      )}
      <p id={helpId} className="text-sm text-muted">
        {t('panel.settings.connections.scope')}
      </p>
      <p className="text-sm text-muted">{t('panel.settings.connections.account')}</p>
      <DraftCodingConnection location={location} visibility={visibility} />
    </section>
  )
}
