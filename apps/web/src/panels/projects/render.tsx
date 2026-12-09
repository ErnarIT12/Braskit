import type { ClientSession } from '@braskit/client-core'
import { createI18n, type Language } from '@braskit/i18n'
import { render } from '@testing-library/react'
import { AppProviders } from '../../providers.tsx'
import { projectsPanel } from './index.ts'

/** Renders the projects panel the way the workbench hosts it. */
export function renderProjects(session: ClientSession, language: Language = 'en') {
  const Panel = projectsPanel.component
  return render(
    <AppProviders i18n={createI18n(language)} session={session}>
      <Panel
        params={{}}
        panelId="projects"
        api={{ setTitle() {}, close() {}, updateParams() {} }}
      />
    </AppProviders>,
  )
}
