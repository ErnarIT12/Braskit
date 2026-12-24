import { Button } from '@braskit/ui'
import { useWorkbench } from '@braskit/workbench/react'
import {
  ActivityIcon,
  FileTextIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  HouseIcon,
  MessageSquareIcon,
  PencilIcon,
  SettingsIcon,
} from 'lucide-react'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useBridge } from './providers.tsx'

const TOOLS = [
  { panel: 'welcome', label: 'shell.navigation.home', Icon: HouseIcon },
  { panel: 'projects', label: 'panel.projects.title', Icon: FolderOpenIcon },
  { panel: 'agent', label: 'shell.navigation.review', Icon: MessageSquareIcon },
  { panel: 'runs', label: 'panel.runs.title', Icon: ActivityIcon },
  { panel: 'worktrees', label: 'panel.worktrees.title', Icon: GitBranchIcon },
  { panel: 'github', label: 'panel.github.title', Icon: GitPullRequestIcon },
  { panel: 'local-file', label: 'panel.localFile.title', Icon: FileTextIcon },
  { panel: 'sketch', label: 'panel.sketch.title', Icon: PencilIcon },
  { panel: 'settings', label: 'panel.settings.title', Icon: SettingsIcon },
] as const

/** Launches the same registered dock panels as Welcome and the command palette. */
export function WorkbenchNavigation(): ReactElement {
  const { t } = useTranslation()
  const { api, navigationReady } = useWorkbench()
  const tools = useBridge()?.github ? TOOLS : TOOLS.filter((tool) => tool.panel !== 'github')
  return (
    <nav
      aria-label={t('shell.navigation.label')}
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-border bg-surface px-2 py-1"
    >
      {tools.map(({ panel, label, Icon }) => (
        <Button
          key={panel}
          variant="ghost"
          size="sm"
          className="h-auto min-h-(--bk-row-height) min-w-0 max-w-full whitespace-normal wrap-anywhere"
          disabled={!navigationReady}
          onClick={() => navigationReady && api.openPanel(panel)}
        >
          <Icon aria-hidden="true" />
          {t(label)}
        </Button>
      ))}
    </nav>
  )
}
