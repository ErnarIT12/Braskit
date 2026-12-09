import { createPanelRegistry } from '@braskit/workbench'
import { projectsPanel } from './projects/index.ts'
import { serverPanel } from './server.tsx'
import { settingsPanel } from './settings/index.ts'
import { welcomePanel } from './welcome.tsx'

export const panelRegistry = createPanelRegistry([
  welcomePanel,
  projectsPanel,
  settingsPanel,
  serverPanel,
])
