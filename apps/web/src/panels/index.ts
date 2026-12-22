import { createPanelRegistry } from '@braskit/workbench'
import { agentPanel } from './agent/AgentPanel.tsx'
import { githubPanel } from './github/GitHubPanel.tsx'
import { localFilePanel } from './local-file/LocalFilePanel.tsx'
import { projectsPanel } from './projects/index.ts'
import { serverPanel } from './server.tsx'
import { settingsPanel } from './settings/index.ts'
import { sketchPanel } from './sketch/SketchPanel.tsx'
import { welcomePanel } from './welcome.tsx'
import { worktreesPanel } from './worktrees.tsx'

export const panelRegistry = createPanelRegistry([
  welcomePanel,
  projectsPanel,
  worktreesPanel,
  agentPanel,
  githubPanel,
  localFilePanel,
  sketchPanel,
  settingsPanel,
  serverPanel,
])
