import type { ClientSession } from '@braskit/client-core'
import type { BraskitBridge } from '@braskit/contracts'
import { createI18n, type Language } from '@braskit/i18n'
import { render } from '@testing-library/react'
import { AppProviders } from '../../providers.tsx'
import { projectsPanel } from './index.ts'

/** Renders the projects panel the way the workbench hosts it. */
export function renderProjects(
  session: ClientSession,
  options: { language?: Language; bridge?: BraskitBridge } = {},
) {
  const Panel = projectsPanel.component
  return render(
    <AppProviders
      i18n={createI18n(options.language ?? 'en')}
      session={session}
      bridge={options.bridge}
    >
      <Panel
        params={{}}
        panelId="projects"
        api={{ setTitle() {}, close() {}, updateParams() {} }}
      />
    </AppProviders>,
  )
}

/** The part of the desktop bridge that the projects panel uses. */
export function folderBridge(pickFolder: () => Promise<string | null>): BraskitBridge {
  return {
    version: 1,
    platform: 'windows',
    connection: () => Promise.reject(new Error('not used')),
    storage: { get: () => Promise.reject(new Error('not used')), set: () => Promise.resolve() },
    dialog: { pickFolder },
  }
}
