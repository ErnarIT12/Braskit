import { defineCommand, definePanel } from '@braskit/workbench'
import { FolderIcon } from 'lucide-react'
import { z } from 'zod'
import { requestAddProject } from './add-request.ts'
import { ProjectsPanel } from './ProjectsPanel.tsx'

export const projectsPanel = definePanel({
  type: 'projects',
  title: (t) => t('panel.projects.title'),
  icon: FolderIcon,
  component: ProjectsPanel,
  params: z.object({}),
  defaultPlacement: 'left',
  commands: [
    defineCommand({
      id: 'projects.open',
      title: (t) => t('command.projects.open'),
      run: ({ workbench }) => workbench.openPanel('projects'),
    }),
    defineCommand({
      id: 'projects.add',
      title: (t) => t('command.projects.add'),
      run: ({ workbench }) => {
        workbench.openPanel('projects')
        requestAddProject()
      },
    }),
  ],
})
