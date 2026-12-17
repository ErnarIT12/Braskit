import { createPanelRegistry } from '@braskit/workbench'
import { agentPanel } from './agent/AgentPanel.tsx'
import { projectsPanel } from './projects/index.ts'
import { serverPanel } from './server.tsx'
import { settingsPanel } from './settings/index.ts'
import { welcomePanel } from './welcome.tsx'
import { worktreesPanel } from './worktrees.tsx'

export const panelRegistry = createPanelRegistry([
  welcomePanel,
  projectsPanel,
  worktreesPanel,
  agentPanel,
  settingsPanel,
  serverPanel,
])
