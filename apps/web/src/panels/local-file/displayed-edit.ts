import { rawTextareaOffset, textareaDisplayValue } from '../../review-handoff/selection-text.ts'
import { reviewComparisonFits as textFits } from '../agent/compare-review.ts'

export type DisplayedEdit =
  | { kind: 'ready'; draft: string }
  | { kind: 'draftLimit' | 'draftInvalid' | 'draftLineBreaks' }

function splitsCharacter(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false
  const left = text.charCodeAt(offset - 1)
  const right = text.charCodeAt(offset)
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff
}

/** A uniform original retains its line-ending style; mixed/no endings use LF for new breaks. */
function insertionBreak(original: string): string {
  let first: string | undefined
  for (const match of original.matchAll(/\r\n|\r|\n/g)) {
    if (first !== undefined && match[0] !== first) return '\n'
    first = match[0]
  }
  return first ?? '\n'
}

/**
 * The textarea supplies only its normalized new value, not a reliable edit range.
 * Preserve the longest common displayed prefix and non-overlapping suffix, expanded
 * as needed to whole Unicode characters. Translate those boundaries back to raw text.
 * The middle can contain several native edits (e.g. paste or undo); no intent is guessed.
 */
export function mergeDisplayedEdit(original: string, raw: string, next: string): DisplayedEdit {
  if (!textFits(original) || !textFits(raw) || !textFits(next)) return { kind: 'draftLimit' }
  if (
    !original.isWellFormed() ||
    !raw.isWellFormed() ||
    !next.isWellFormed() ||
    original.includes('\0') ||
    raw.includes('\0') ||
    next.includes('\0') ||
    next.includes('\r')
  )
    return { kind: 'draftInvalid' }
  const before = textareaDisplayValue(raw)
  if (before === next) return { kind: 'ready', draft: raw }
  let start = 0
  while (start < before.length && start < next.length && before[start] === next[start]) start++
  while (splitsCharacter(before, start) || splitsCharacter(next, start)) start--
  let tail = 0
  while (
    tail < before.length - start &&
    tail < next.length - start &&
    before[before.length - tail - 1] === next[next.length - tail - 1]
  )
    tail++
  while (splitsCharacter(before, before.length - tail) || splitsCharacter(next, next.length - tail))
    tail--
  const rawStart = rawTextareaOffset(raw, start)
  const rawEnd = rawTextareaOffset(raw, before.length - tail)
  const lineBreak = insertionBreak(original)
  const middle = next.slice(start, next.length - tail).replace(/\n/g, () => lineBreak)
  const draft = raw.slice(0, rawStart) + middle + raw.slice(rawEnd)
  if (!draft.isWellFormed() || draft.includes('\0')) return { kind: 'draftInvalid' }
  // Never silently change the displayed edit or fuse raw neighboring breaks.
  if (textareaDisplayValue(draft) !== next) return { kind: 'draftLineBreaks' }
  return textFits(draft) ? { kind: 'ready', draft } : { kind: 'draftLimit' }
}
