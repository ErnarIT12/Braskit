import type { BuiltinPreset } from '@braskit/workbench'

export const DEFAULT_PRESET = 'standard'

/** The layouts that ship with the application. */
export const appPresets: readonly BuiltinPreset[] = [
  {
    id: DEFAULT_PRESET,
    title: (t) => t('shell.preset.standard'),
    build(builder) {
      const welcome = builder.addPanel({ type: 'welcome' })
      builder.addPanel({
        type: 'projects',
        position: { referencePanel: welcome, direction: 'left' },
      })
      builder.addPanel({
        type: 'server',
        position: { referencePanel: welcome, direction: 'below' },
      })
    },
  },
  {
    id: 'focus',
    title: (t) => t('shell.preset.focus'),
    build(builder) {
      builder.addPanel({ type: 'welcome' })
    },
  },
]
