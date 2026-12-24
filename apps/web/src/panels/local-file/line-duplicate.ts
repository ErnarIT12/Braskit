import { textareaDisplayValue } from '../../review-handoff/selection-text.ts'
import { reviewComparisonFits as textFits } from '../agent/compare-review.ts'
import { applyDisplayedChanges } from './displayed-edit.ts'
import { validDraftRange, type DraftRange } from './draft-position.ts'
import type { LineIndentResult } from './line-indent.ts'

/** Copy all touched logical lines below the block; keep the original raw ranges unchanged. */
export function duplicateDraftLines(
  original: string,
  raw: string,
  display: string,
  range: DraftRange,
): LineIndentResult {
  if (!textFits(original) || !textFits(raw) || !textFits(display)) return { kind: 'draftLimit' }
  if (display !== textareaDisplayValue(raw) || !validDraftRange(display, range))
    return { kind: 'draftInvalid' }

  const { start, end } = range
  const first = start === 0 ? 0 : display.lastIndexOf('\n', start - 1) + 1
  // Selection end is exclusive. At EOF, the logical last line may be empty.
  const last = start === end ? start : end - 1
  const newline = display.indexOf('\n', last)
  const at = newline === -1 ? display.length : newline + 1
  const insert = newline === -1 ? '\n' + display.slice(first) : display.slice(first, at)
  const delta = at - first + (newline === -1 ? 1 : 0)
  const result = applyDisplayedChanges(original, raw, display, [{ from: at, to: at, insert }])
  if (result.kind !== 'ready') return result
  const selected = { start: start + delta, end: end + delta }
  if (!validDraftRange(result.display, selected)) return { kind: 'draftInvalid' }
  return { ...result, range: selected, changed: result.draft !== raw }
}
