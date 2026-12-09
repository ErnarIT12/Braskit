import type { WorkbenchNotice } from '@braskit/workbench/react'

export type AppNotice = WorkbenchNotice | { kind: 'settings_restore_failed'; detail: string }
