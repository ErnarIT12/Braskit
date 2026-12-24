import { textareaDisplayValue } from '../../review-handoff/selection-text.ts'
import { reviewComparisonFits as textFits } from '../agent/compare-review.ts'
import { applyDisplayedChanges, splitsCharacter, type DisplayedChange } from './displayed-edit.ts'
import { draftPositionAt, type DraftRange } from './draft-position.ts'

export type IndentMode = 'indent' | 'outdent'
export type LineIndentResult =
  | { kind: 'ready'; draft: string; display: string; range: DraftRange; changed: boolean }
  | { kind: 'draftLimit' | 'draftInvalid' | 'draftLineBreaks' }

function mapBoundary(changes: readonly DisplayedChange[], offset: number): number {
  let delta = 0
  for (const change of changes) {
    if (offset < change.from) break
    // At insertion follow new indent; within removed indent clamp to remaining line start.
    if (offset <= change.to) return change.from + delta + change.insert.length
    delta += change.insert.length - (change.to - change.from)
  }
  return offset + delta
}

/** Indent touched logical lines by two spaces, or remove up to two spaces/one leading tab. */
export function indentDraftLines(
  original: string,
  raw: string,
  display: string,
  range: DraftRange,
  mode: IndentMode,
): LineIndentResult {
  if (!textFits(original) || !textFits(raw) || !textFits(display)) return { kind: 'draftLimit' }
  const { start, end } = range
  if (
    display !== textareaDisplayValue(raw) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > display.length ||
    splitsCharacter(display, start) ||
    splitsCharacter(display, end) ||
    (mode !== 'indent' && mode !== 'outdent')
  )
    return { kind: 'draftInvalid' }
  const first = start === 0 ? 0 : display.lastIndexOf('\n', start - 1) + 1
  // End-exclusive selection at the next line's start must not change that line.
  const last = end === start ? start : end - 1
  const changes: DisplayedChange[] = []
  let line = first
  while (line <= last) {
    if (mode === 'indent') changes.push({ from: line, to: line, insert: '  ' })
    else {
      let count = 0
      if (display[line] === '\t') count = 1
      else while (count < 2 && display[line + count] === ' ') count++
      if (count > 0) changes.push({ from: line, to: line + count, insert: '' })
    }
    const newline = display.indexOf('\n', line)
    if (newline === -1) break
    line = newline + 1
  }
  const result = applyDisplayedChanges(original, raw, display, changes)
  if (result.kind !== 'ready') return result
  const next = { start: mapBoundary(changes, start), end: mapBoundary(changes, end) }
  if (
    next.end < next.start ||
    !draftPositionAt(result.display, next.start) ||
    !draftPositionAt(result.display, next.end)
  )
    return { kind: 'draftInvalid' }
  return { ...result, range: next, changed: result.draft !== raw }
}
