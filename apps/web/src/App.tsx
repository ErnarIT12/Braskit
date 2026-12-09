import type { BraskitBridge } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { Workbench, useWorkbench, type WorkbenchNotice } from '@braskit/workbench/react'
import { useCallback, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { windowTimers, type Bootstrapped } from './bootstrap.ts'
import { Notices, type AppNotice } from './Notices.tsx'
import { panelRegistry } from './panels/index.ts'
import { appPresets, DEFAULT_PRESET } from './presets.ts'
import { AppProviders, useSession } from './providers.tsx'
import { StatusBar } from './StatusBar.tsx'

declare global {
  interface Window {
    // Present only in the desktop app, where its preload script defines it.
    braskit?: BraskitBridge
  }
}

export type AppProps = Bootstrapped & { bridge?: BraskitBridge | undefined }

const timers = windowTimers(window)
const NO_COMMANDS: never[] = []

/** Shown instead of the workbench when the server turns this client away. */
function Blocked(props: { reason: 'unauthorized' | 'incompatible'; supported: readonly number[] }) {
  const { t } = useTranslation()
  const session = useSession()
  return (
    <main
      className="grid h-full place-content-center justify-items-start gap-(--bk-space-4) p-(--bk-space-5)"
      data-testid="connection-blocked"
      data-reason={props.reason}
    >
      <h1 className="text-2xl font-bold">{t(`shell.${props.reason}.title`)}</h1>
      <p className="max-w-prose text-muted">
        {props.reason === 'unauthorized'
          ? t('shell.unauthorized.hint')
          : t('shell.incompatible.hint', {
              versions: props.supported.join(', ') || t('shell.incompatible.unknownVersions'),
            })}
      </p>
      <Button onClick={() => session.reconnectNow()}>{t('common.retry')}</Button>
    </main>
  )
}

/** The status bar needs the workbench to open the server panel, so it sits inside it. */
function WorkbenchStatusBar() {
  const { api } = useWorkbench()
  return <StatusBar onOpenServer={() => api.openPanel('server')} />
}

function Shell(props: AppProps) {
  const { session, storage, settings, platform, bridge } = props
  const connection = useStore(session.connection)
  const [notices, setNotices] = useState<readonly AppNotice[]>(props.notices)
  const services = useMemo(() => ({ session, ...(bridge ? { bridge } : {}) }), [session, bridge])
  const onNotice = useCallback(
    (notice: WorkbenchNotice) => setNotices((current) => [...current, notice]),
    [],
  )
  const dismiss = useCallback(
    (notice: AppNotice) => setNotices((current) => current.filter((item) => item !== notice)),
    [],
  )
  return (
    <div className="h-dvh bg-bg text-fg">
      {connection.status === 'unauthorized' || connection.status === 'incompatible' ? (
        <Blocked
          reason={connection.status}
          supported={connection.status === 'incompatible' ? connection.supported : []}
        />
      ) : (
        <Workbench
          registry={panelRegistry}
          commands={NO_COMMANDS}
          presets={appPresets}
          defaultPresetId={DEFAULT_PRESET}
          storage={storage}
          settings={settings}
          services={services}
          platform={platform}
          timers={timers}
          onNotice={onNotice}
        >
          <Notices notices={notices} onDismiss={dismiss} />
          <WorkbenchStatusBar />
        </Workbench>
      )}
    </div>
  )
}

export function App(props: AppProps): ReactElement {
  return (
    <AppProviders i18n={props.i18n} session={props.session} bridge={props.bridge}>
      <Shell {...props} />
    </AppProviders>
  )
}
