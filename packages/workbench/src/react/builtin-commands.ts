import { defineCommand, type CommandDef } from '../commands.ts'
import type { KeybindingDef } from '../keybindings.ts'

const PRESET_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

/** The commands that every workbench has, whatever the application adds. */
export const builtinCommands: readonly CommandDef[] = [
  defineCommand({
    id: 'workbench.palette',
    title: (t) => t('command.workbench.palette'),
    run: ({ workbench }) => workbench.openPalette(),
  }),
  defineCommand({
    id: 'workbench.resetLayout',
    title: (t) => t('command.workbench.resetLayout'),
    run: ({ workbench }) => workbench.resetLayout(),
  }),
  defineCommand({
    id: 'workbench.saveLayoutAsPreset',
    title: (t) => t('command.workbench.saveLayoutAsPreset'),
    run: ({ workbench }) => workbench.openSavePresetDialog(),
  }),
  ...PRESET_SLOTS.map((slot) =>
    defineCommand({
      id: `workbench.applyPreset.${slot}`,
      title: (t) => t('command.workbench.applyPreset', { number: slot }),
      run: ({ workbench }) => workbench.applyPresetAt(slot - 1),
    }),
  ),
  defineCommand({
    id: 'workbench.focusNextGroup',
    title: (t) => t('command.workbench.focusNextGroup'),
    run: ({ workbench }) => workbench.focusGroup('next'),
  }),
  defineCommand({
    id: 'workbench.focusPreviousGroup',
    title: (t) => t('command.workbench.focusPreviousGroup'),
    run: ({ workbench }) => workbench.focusGroup('previous'),
  }),
  defineCommand({
    id: 'workbench.popoutGroup',
    title: (t) => t('command.workbench.popoutGroup'),
    run: ({ workbench }) => workbench.popoutActiveGroup(),
  }),
]

/**
 * The palette and the focus keys work inside text fields too. The preset slots would clash with
 * typing on layouts that produce characters with Ctrl+Alt, so they wait for a free focus.
 */
export const builtinKeybindings: readonly KeybindingDef[] = [
  { command: 'workbench.palette', key: 'Mod+K', when: 'global' },
  { command: 'workbench.palette', key: 'Mod+Shift+P', when: 'global' },
  ...PRESET_SLOTS.map((slot): KeybindingDef => ({
    command: `workbench.applyPreset.${slot}`,
    key: `Ctrl+Alt+${slot}`,
    when: 'not-editable',
  })),
  { command: 'workbench.focusNextGroup', key: 'F6', when: 'global' },
  { command: 'workbench.focusPreviousGroup', key: 'Shift+F6', when: 'global' },
]
