import type { ReviewDiffLine } from '../agent/compare-review.ts'

export type LocalFile = { id: number; name: string; size: number; original: string; draft: string }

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
    | 'batchLimit'
    | 'downloadFailed'
}

/** A selected filename is display data, not a path or a workbench title. */
export function displayName(name: string): string {
  return name.slice(0, 255).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '�')
}
