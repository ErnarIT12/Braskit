import { projectsTopic } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useWorkbench } from '@braskit/workbench/react'
import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { registration } from '../project-switch/authority.ts'
import {
  ConnectionsShortcutContext,
  useBridge,
  useConnection,
  useReviewConfiguration,
  useReviewSending,
  useSession,
} from '../providers.tsx'
import { useReviewSendOrigin } from '../review-send-origin.ts'

const buttonClass =
  'h-auto min-h-(--bk-row-height) min-w-0 max-w-full whitespace-normal wrap-anywhere'

/** A contextual entry to the existing tools, not an additional layout or data source. */
export function ProjectHome({
  projectId,
  location,
}: {
  projectId: string
  location: PanelWindowLocation | undefined
}) {
  const { t } = useTranslation()
  const { api, navigationReady } = useWorkbench()
  const shortcut = useContext(ConnectionsShortcutContext)
  const client = useSession()
  const hasGitHub = Boolean(useBridge()?.github)
  const connection = useConnection()
  const review = useReviewConfiguration()
  const { snapshot } = useReviewSending()
  const origin = useReviewSendOrigin(location)
  const rows = useStore(client.collection(projectsTopic))
  const canRead = connection.status === 'open' && connection.session.scopes.includes('read')
  const canWrite = connection.status === 'open' && connection.session.scopes.includes('write')
  const row = canRead ? registration(rows, projectId) : null
  const project = typeof row === 'object' && row !== null ? row : null
  const inspected = project?.inspection.status === 'ok'
  const status = project
    ? t(`panel.projects.inspection.${project.inspection.status}`)
    : canRead && rows.status === 'loading'
      ? t('panel.projects.loading')
      : t('panel.projectHome.unavailable')
  const readiness = snapshot.paused
    ? t('panel.settings.connections.paused')
    : connection.status !== 'open'
      ? t('panel.projectHome.reviewOffline')
      : !canRead
        ? t('panel.projectHome.reviewNoRead')
        : !canWrite
          ? t('panel.projectHome.reviewReadOnly')
          : !inspected
            ? t('panel.projectHome.reviewProject')
            : origin.outside
              ? t('panel.settings.connections.dockedSend')
              : review === 'configured'
                ? t('panel.projectHome.configured')
                : t(`panel.settings.connections.state.${review}`)
  function openConnections() {
    if (!navigationReady) return
    if (shortcut) shortcut.open(() => api.openPanel('settings'))
    else api.openPanel('settings')
  }

  const tools = [
    {
      id: 'local-file',
      title: t('panel.projectHome.editTitle'),
      hint: t('panel.projectHome.editHint'),
      button: t('panel.localFile.title'),
    },
    {
      id: 'agent',
      title: t('panel.projectHome.reviewTitle'),
      hint: t('panel.projectHome.reviewHint'),
      button: t('panel.agent.open'),
    },
    {
      id: 'runs',
      title: t('panel.runs.title'),
      hint: t('panel.runs.homeHint'),
      button: t('panel.runs.open'),
    },
    {
      id: 'worktrees',
      title: t('panel.projectHome.worktreesTitle'),
      hint: t('panel.projectHome.worktreesHint'),
      button: t('panel.worktrees.open'),
    },
    {
      id: 'github',
      title: t('panel.projectHome.githubTitle'),
      hint: t('panel.projectHome.githubHint'),
      button: t('panel.projectHome.openGitHub'),
    },
    {
      id: 'sketch',
      title: t('panel.projectHome.sketchTitle'),
      hint: t('panel.projectHome.sketchHint'),
      button: t('panel.sketch.open'),
    },
  ] as const
  const shownTools = hasGitHub ? tools : tools.filter((tool) => tool.id !== 'github')
  return (
    <section
      aria-label={t('panel.projectHome.title')}
      data-testid="panel-welcome"
      className="flex h-full min-w-0 flex-col gap-(--bk-space-5) overflow-auto p-(--bk-space-5)"
    >
      <header className="flex min-w-0 flex-col gap-(--bk-space-2)">
        <p className="text-sm font-semibold text-muted">{t('panel.projectHome.title')}</p>
        <h1 className="text-2xl font-bold wrap-anywhere" dir="auto">
          {project?.name ?? t('panel.projectHome.title')}
        </h1>
        <div role="status" className="flex flex-col gap-(--bk-space-1) text-sm text-muted">
          <p>
            {t('panel.projectHome.folder')}: {status}
          </p>
          {inspected && (
            <p>
              {t(
                project.inspection.isGitRepo ? 'panel.projectHome.git' : 'panel.projectHome.noGit',
              )}
            </p>
          )}
        </div>
        <div>
          <Button
            variant="secondary"
            className={buttonClass}
            disabled={!navigationReady}
            onClick={() => navigationReady && api.openPanel('projects')}
          >
            {t('panel.projects.title')}
          </Button>
        </div>
      </header>
      <ol className="flex flex-col gap-(--bk-space-3)">
        {shownTools.map((tool) => (
          <li
            key={tool.id}
            className="flex min-w-0 flex-col gap-(--bk-space-2) rounded-(--bk-radius) border border-border bg-surface p-(--bk-space-3)"
          >
            <h2 className="text-sm font-semibold">{tool.title}</h2>
            <p className="text-sm text-muted">{tool.hint}</p>
            {tool.id === 'agent' && (
              <p role="status" className="text-sm">
                {readiness}
              </p>
            )}
            <div className="flex flex-wrap gap-(--bk-space-2)">
              <Button
                variant="secondary"
                className={buttonClass}
                disabled={!navigationReady}
                onClick={() => navigationReady && api.openPanel(tool.id)}
              >
                {tool.button}
              </Button>
              {tool.id === 'agent' && (
                <Button
                  variant="secondary"
                  className={buttonClass}
                  disabled={!navigationReady}
                  onClick={openConnections}
                >
                  {t('panel.projectHome.openConnections')}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}
