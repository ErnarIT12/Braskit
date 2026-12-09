import { createPanelRegistry } from '@braskit/workbench'
import { serverPanel } from './server.tsx'
import { welcomePanel } from './welcome.tsx'

export const panelRegistry = createPanelRegistry([welcomePanel, serverPanel])
