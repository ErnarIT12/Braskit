import { Button } from '@braskit/ui'
import { definePanel } from '@braskit/workbench'
import { ServerIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useConnection, useDiagnostics, useSession } from '../providers.tsx'

function Row(props: { label: string; testId: string; value: string }) {
  return (
    <div className="flex flex-wrap gap-x-(--bk-space-4)">
      <dt className="min-w-56 text-sm text-muted">{props.label}</dt>
      <dd className="font-mono text-sm break-all" data-testid={props.testId}>
        {props.value}
      </dd>
    </div>
  )
}

function Server() {
  const { t } = useTranslation()
  const session = useSession()
  const connection = useConnection()
  const { reconnects, lastReason } = useDiagnostics()
  const none = t('panel.server.none')
  const open = connection.status === 'open' ? connection : null
  return (
    <div
      className="flex h-full flex-col gap-(--bk-space-4) overflow-auto p-(--bk-space-5)"
      data-testid="panel-server"
    >
      <dl className="flex flex-col gap-(--bk-space-2)">
        <Row
          label={t('panel.welcome.connection')}
          testId="server-status"
          value={t(`connection.${connection.status}`)}
        />
        <Row
          label={t('panel.server.name')}
          testId="server-name"
          value={open?.server.name ?? none}
        />
        <Row
          label={t('panel.server.version')}
          testId="server-version"
          value={open?.server.version ?? none}
        />
        <Row
          label={t('panel.server.protocol')}
          testId="server-protocol"
          value={open ? String(open.protocol) : none}
        />
        <Row
          label={t('panel.server.session')}
          testId="server-session"
          value={open?.session.id ?? none}
        />
        <Row
          label={t('panel.server.scopes')}
          testId="server-scopes"
          value={open ? open.session.scopes.join(', ') || none : none}
        />
        <Row
          label={t('panel.server.attempts')}
          testId="server-attempts"
          value={String(reconnects)}
        />
        <Row
          label={t('panel.server.lastReason')}
          testId="server-reason"
          value={lastReason ?? none}
        />
      </dl>
      <div>
        <Button variant="secondary" onClick={() => session.reconnectNow()}>
          {t('panel.server.reconnect')}
        </Button>
      </div>
    </div>
  )
}

export const serverPanel = definePanel({
  type: 'server',
  title: (t) => t('panel.server.title'),
  icon: ServerIcon,
  component: Server,
  params: z.object({}),
  defaultPlacement: 'bottom',
})
