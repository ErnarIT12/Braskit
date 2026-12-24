import { BraskitMark, Button, Kbd } from '@braskit/ui'
import { definePanel, formatChord, type PanelHostApi } from '@braskit/workbench'
import { useWorkbench } from '@braskit/workbench/react'
import {
  ActivityIcon,
  FolderPlusIcon,
  GitBranchIcon,
  HouseIcon,
  PencilIcon,
  SettingsIcon,
  MessageSquareIcon,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useConnection, useWorkbenchProject } from '../providers.tsx'
import { ProjectHome } from './ProjectHome.tsx'
import { openAddProject } from './projects/add-request.ts'

/** The commands the panel advertises, in this order. */
const SHORTCUT_COMMANDS = [
  'workbench.palette',
  'workbench.focusNextGroup',
  'workbench.applyPreset.1',
] as const

function Welcome({ api }: { api: PanelHostApi }) {
  const projectId = useWorkbenchProject()
  return projectId === null ? (
    <SharedWelcome />
  ) : (
    <ProjectHome projectId={projectId} location={api.windowLocation} />
  )
}

function SharedWelcome() {
  const { t } = useTranslation()
  const connection = useConnection()
  const { api, commands, keybindings, platform, navigationReady } = useWorkbench()
  return (
    <div
      className="flex h-full flex-col gap-(--bk-space-5) overflow-auto p-(--bk-space-5)"
      data-testid="panel-welcome"
    >
      <div className="flex flex-col gap-(--bk-space-2)">
        <h1 className="flex items-center gap-(--bk-space-2) text-2xl font-bold">
          <BraskitMark className="text-accent" size={32} />
          {t('app.name')}
        </h1>
        <p className="text-sm text-muted">
          {t('panel.welcome.connection')}:{' '}
          <span data-testid="welcome-connection" data-status={connection.status}>
            {t(`connection.${connection.status}`)}
          </span>
        </p>
      </div>
      <section className="flex flex-col gap-(--bk-space-3)">
        <h2 className="text-sm font-semibold text-muted">{t('panel.welcome.shortcuts')}</h2>
        <ul className="flex flex-col gap-(--bk-space-2)">
          {SHORTCUT_COMMANDS.map((id) => {
            const command = commands.find((candidate) => candidate.id === id)
            if (!command) return null
            const chords = keybindings.bindings.filter((binding) => binding.command === id)
            return (
              <li
                key={id}
                className="flex flex-wrap items-center gap-(--bk-space-3)"
                data-command={id}
              >
                <span className="min-w-48 text-sm">{command.title(t)}</span>
                {chords.length > 0 ? (
                  chords.map((binding) => (
                    <Kbd key={formatChord(binding.chord, platform)}>
                      {formatChord(binding.chord, platform)}
                    </Kbd>
                  ))
                ) : (
                  <span className="text-xs text-muted">{t('panel.welcome.noShortcut')}</span>
                )}
              </li>
            )
          })}
        </ul>
      </section>
      <div className="flex flex-wrap gap-(--bk-space-2)">
        <Button onClick={() => openAddProject(api)}>
          <FolderPlusIcon aria-hidden="true" />
          {t('panel.welcome.addProject')}
        </Button>
        <Button variant="secondary" onClick={() => api.openPanel('agent')}>
          <MessageSquareIcon aria-hidden="true" />
          {t('panel.agent.open')}
        </Button>
        <Button
          variant="secondary"
          disabled={!navigationReady}
          title={t('panel.runs.sharedHomeHint')}
          onClick={() => {
            if (navigationReady) api.openPanel('runs')
          }}
        >
          <ActivityIcon aria-hidden="true" />
          {t('panel.runs.open')}
        </Button>
        <Button variant="secondary" onClick={() => api.openPanel('sketch')}>
          <PencilIcon aria-hidden="true" />
          {t('panel.sketch.open')}
        </Button>
        <Button variant="secondary" onClick={() => api.openPanel('worktrees')}>
          <GitBranchIcon aria-hidden="true" />
          {t('panel.worktrees.open')}
        </Button>
        <Button variant="secondary" onClick={() => api.openPanel('settings')}>
          <SettingsIcon aria-hidden="true" />
          {t('panel.welcome.openSettings')}
        </Button>
        <Button variant="secondary" onClick={() => api.openPalette()}>
          {t('panel.welcome.openPalette')}
        </Button>
      </div>
    </div>
  )
}

export const welcomePanel = definePanel({
  type: 'welcome',
  title: (t) => t('panel.welcome.title'),
  icon: HouseIcon,
  component: Welcome,
  params: z.object({}),
})
