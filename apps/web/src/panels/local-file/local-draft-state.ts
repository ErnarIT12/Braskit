import type { ClientSession, ConnectionState } from '@braskit/client-core'
import type { PanelWindowLocation } from '@braskit/workbench'
import type { ReviewDiffLine } from '../agent/compare-review.ts'

export type LocalFile = {
  id: number
  name: string
  size: number
  original: string
  draft: string
  untitled?: true
}

export type State = {
  owner: object
  files: readonly LocalFile[]
  index: number
  diff: readonly ReviewDiffLine[] | null
  status:
    | 'idle'
    | 'loading'
    | 'unsupported'
    | 'tooLarge'
    | 'draftLimit'
    | 'draftInvalid'
    | 'draftLineBreaks'
    | 'batchLimit'
    | 'downloadFailed'
}

/** A selected filename is display data, not a path or a workbench title. */
export function displayName(name: string): string {
  return name.slice(0, 255).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '�')
}

/** Recheck the local file grant after host callbacks that can retire the current workbench. */
export function permitsLocalDraft(
  exact: () => boolean,
  location: PanelWindowLocation | undefined,
  connection: ConnectionState,
  session: ClientSession,
): boolean {
  try {
    return (
      exact() &&
      location?.isPoppedOut() === false &&
      connection === session.connection.getState() &&
      exact()
    )
  } catch {
    return false
  }
}
