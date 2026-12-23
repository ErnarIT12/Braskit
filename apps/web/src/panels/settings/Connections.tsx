import { useCallback, useContext, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ConnectionsShortcutContext, useReviewConfiguration } from '../../providers.tsx'

export function Connections(): ReactElement {
  const { t } = useTranslation()
  const review = useReviewConfiguration()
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
        <dd role="status" className="text-muted">
          {t(`panel.settings.connections.state.${review}`)}
        </dd>
      </dl>
      <p className="text-sm text-muted">{t('panel.settings.connections.description')}</p>
    </section>
  )
}
