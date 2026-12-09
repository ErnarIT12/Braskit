import { defineCommand, definePanel } from '@braskit/workbench'
import { SettingsIcon } from 'lucide-react'
import { z } from 'zod'
import { SettingsPanel } from './SettingsPanel.tsx'

export const settingsPanel = definePanel({
  type: 'settings',
  title: (t) => t('panel.settings.title'),
  icon: SettingsIcon,
  component: SettingsPanel,
  params: z.object({}),
  commands: [
    defineCommand({
      id: 'settings.open',
      title: (t) => t('command.settings.open'),
      run: ({ workbench }) => workbench.openPanel('settings'),
    }),
  ],
})
