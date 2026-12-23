import { Button } from '@braskit/ui'
import { useWorkbench } from '@braskit/workbench/react'
import {
  FileTextIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  MessageSquareIcon,
  PencilIcon,
  SettingsIcon,
  TerminalIcon,
} from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useBridge } from './providers.tsx'

const TOOLS = [
  { panel: 'projects', label: 'panel.projects.title', Icon: FolderOpenIcon },
  { panel: 'agent', label: 'shell.navigation.review', Icon: MessageSquareIcon },
  { panel: 'worktrees', label: 'panel.worktrees.title', Icon: GitBranchIcon },
  { panel: 'github', label: 'panel.github.title', Icon: GitPullRequestIcon },
  { panel: 'local-file', label: 'panel.localFile.title', Icon: FileTextIcon },
  { panel: 'sketch', label: 'panel.sketch.title', Icon: PencilIcon },
  { panel: 'settings', label: 'panel.settings.title', Icon: SettingsIcon },
] as const

/** Launches the same registered dock panels as Welcome and the command palette. */
export function WorkbenchNavigation(): ReactElement {
  const { t, i18n } = useTranslation()
  const { api } = useWorkbench()
  const bridge = useBridge()
  const tools = bridge?.github ? TOOLS : TOOLS.filter((tool) => tool.panel !== 'github')
  const terminal = bridge?.terminal
  const [status, setStatus] = useState<'idle' | 'starting' | 'busy' | 'unavailable'>('idle')
  async function requestTerminal() {
    if (!terminal || status === 'starting') return
    setStatus('starting')
    try {
      const response = await terminal.request(i18n.resolvedLanguage === 'ru' ? 'ru' : 'en')
      setStatus(response === 'unavailable' || response === 'busy' ? response : 'idle')
    } catch {
      setStatus('unavailable')
    }
  }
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
          onClick={() => api.openPanel(panel)}
        >
          <Icon aria-hidden="true" />
          {t(label)}
        </Button>
      ))}
      {terminal && (
        <Button
          variant="ghost"
          size="sm"
          disabled={status === 'starting'}
          aria-busy={status === 'starting'}
          onClick={() => void requestTerminal()}
        >
          <TerminalIcon aria-hidden="true" />
          {t('shell.navigation.terminal')}
        </Button>
      )}
      <span className="text-xs text-muted" role="status">
        {status === 'idle' ? '' : t(`shell.navigation.terminalStatus.${status}`)}
      </span>
    </nav>
  )
}
