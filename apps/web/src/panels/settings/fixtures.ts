import type { UserPreset } from '@braskit/workbench'

/** A saved layout with nothing in it: enough for the lists that only show and move presets. */
export function userPreset(n: number, name: string, createdAt?: string): UserPreset {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    name,
    createdAt: createdAt ?? `2026-12-0${n}T10:00:00.000Z`,
    layout: {
      version: 1,
      preset: null,
      workspaceId: 'main',
      dockview: {
        grid: { root: { type: 'leaf' }, width: 100, height: 100, orientation: 'HORIZONTAL' },
        panels: {},
      } as unknown as UserPreset['layout']['dockview'],
    },
  }
}
