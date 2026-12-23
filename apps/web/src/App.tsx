import { ProjectId, projectsTopic, type BraskitBridge } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { Workbench, useWorkbench, type WorkbenchNotice } from '@braskit/workbench/react'
import { useCallback, useContext, useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { windowTimers, type Bootstrapped } from './bootstrap.ts'
import { Notices, type AppNotice } from './Notices.tsx'
import { panelRegistry } from './panels/index.ts'
import { createConnectionsShortcut } from './panels/settings/connections-shortcut.ts'
import { SketchBoardsContext } from './panels/sketch/context.ts'
import { createSketchBoards } from './panels/sketch/model.ts'
import { appPresets, DEFAULT_PRESET } from './presets.ts'
import {
  AppProviders,
  ConnectionsShortcutContext,
  WorkbenchProjectContext,
  useSession,
} from './providers.tsx'
import { projectLayoutStorage } from './project-layout-storage.ts'
import { StatusBar } from './StatusBar.tsx'
import { WorkbenchNavigation } from './WorkbenchNavigation.tsx'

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
  const { api, navigationReady } = useWorkbench()
  const shortcut = useContext(ConnectionsShortcutContext)
  return (
    <StatusBar
      onOpenServer={() => api.openPanel('server')}
      onOpenConnections={
        navigationReady && shortcut ? () => shortcut.open(() => api.openPanel('settings')) : null
      }
    />
  )
}

function Shell(props: AppProps) {
  const { session, storage, settings, platform, bridge } = props
  const connection = useStore(session.connection)
  const { t } = useTranslation()
  const projects = useStore(session.collection(projectsTopic))
  const [choice, setChoice] = useState('')
  const [sketchBoards] = useState(createSketchBoards)
  const projectId =
    bridge && ProjectId.safeParse(choice).success && projects.byId[choice] ? choice : null
  const storageForProject = useMemo(() => projectLayoutStorage(storage), [storage])
  const shortcut = useMemo(createConnectionsShortcut, [projectId, connection, session])
  const scoped = useMemo(() => storageForProject(projectId), [projectId, storageForProject])
  useEffect(() => {
    // A missing registration drops the active scope, but never deletes its layout.
    // In particular, an optimistic removal can still roll back.
    if (projects.status === 'ready' && choice && !projects.byId[choice]) setChoice('')
  }, [choice, projects.byId, projects.status])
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
    <div className="flex h-dvh flex-col bg-bg text-fg">
      {connection.status === 'unauthorized' || connection.status === 'incompatible' ? (
        <Blocked
          reason={connection.status}
          supported={connection.status === 'incompatible' ? connection.supported : []}
        />
      ) : (
        <>
          {bridge && (
            <div className="flex items-center gap-2 border-b border-border px-3 py-1">
              <label htmlFor="workbench-project">{t('shell.projectLayout.label')}</label>
              <select
                id="workbench-project"
                className="min-w-0 rounded-(--bk-radius) border border-border bg-surface px-2"
                value={projectId ?? ''}
                disabled={projects.status !== 'ready'}
                onChange={(event) => setChoice(event.target.value)}
              >
                <option value="">{t('shell.projectLayout.shared')}</option>
                {projects.ids.flatMap((id) => {
                  const project = projects.byId[id]
                  return project && ProjectId.safeParse(id).success
                    ? [
                        <option key={id} value={id}>
                          {project.name}
                        </option>,
                      ]
                    : []
                })}
              </select>
            </div>
          )}
          <div className="min-h-0 flex-1">
            <SketchBoardsContext value={sketchBoards}>
              <ConnectionsShortcutContext value={shortcut}>
                <WorkbenchProjectContext value={projectId}>
                  <Workbench
                    key={projectId ?? 'shared'}
                    onLayoutDispose={scoped.settle}
                    registry={panelRegistry}
                    commands={NO_COMMANDS}
                    presets={appPresets}
                    defaultPresetId={DEFAULT_PRESET}
                    storage={scoped.storage}
                    settings={settings}
                    services={services}
                    platform={platform}
                    timers={timers}
                    onNotice={onNotice}
                    header={<WorkbenchNavigation />}
                  >
                    <Notices notices={notices} onDismiss={dismiss} />
                    <WorkbenchStatusBar />
                  </Workbench>
                </WorkbenchProjectContext>
              </ConnectionsShortcutContext>
            </SketchBoardsContext>
          </div>
        </>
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
