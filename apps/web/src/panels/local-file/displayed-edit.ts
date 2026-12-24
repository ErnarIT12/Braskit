import { rawTextareaOffset, textareaDisplayValue } from '../../review-handoff/selection-text.ts'
import {
  reviewComparisonFits as textFits,
  REVIEW_COMPARE_TEXT_LIMIT,
  REVIEW_COMPARE_LINE_LIMIT,
} from '../agent/compare-review.ts'

export type DisplayedEdit =
  | { kind: 'ready'; draft: string }
  | { kind: 'draftLimit' | 'draftInvalid' | 'draftLineBreaks' }

export function splitsCharacter(text: string, offset: number): boolean {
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

export type DisplayedChange = Readonly<{ from: number; to: number; insert: string }>
export type DisplayedTransaction =
  | { kind: 'ready'; draft: string; display: string }
  | { kind: 'draftLimit' | 'draftInvalid' | 'draftLineBreaks' }

/** Apply exact sorted, disjoint UTF-16 ranges of the current normalized display in one raw splice. */
export function applyDisplayedChanges(
  original: string,
  raw: string,
  display: string,
  changes: readonly DisplayedChange[],
): DisplayedTransaction {
  if (
    !textFits(original) ||
    !textFits(raw) ||
    !textFits(display) ||
    changes.length > REVIEW_COMPARE_LINE_LIMIT
  )
    return { kind: 'draftLimit' }
  if (
    display !== textareaDisplayValue(raw) ||
    !original.isWellFormed() ||
    !raw.isWellFormed() ||
    !display.isWellFormed() ||
    original.includes('\0') ||
    raw.includes('\0') ||
    display.includes('\0') ||
    display.includes('\r')
  )
    return { kind: 'draftInvalid' }
  let previous: DisplayedChange | undefined
  let added = 0,
    removed = 0
  for (const change of changes) {
    if (
      !change ||
      !Number.isSafeInteger(change.from) ||
      !Number.isSafeInteger(change.to) ||
      change.from < 0 ||
      change.to < change.from ||
      change.to > display.length ||
      (previous && (change.from < previous.to || change.from === previous.from)) ||
      splitsCharacter(display, change.from) ||
      splitsCharacter(display, change.to) ||
      typeof change.insert !== 'string'
    )
      return { kind: 'draftInvalid' }
    if (!textFits(change.insert)) return { kind: 'draftLimit' }
    if (
      !change.insert.isWellFormed() ||
      change.insert.includes('\0') ||
      change.insert.includes('\r')
    )
      return { kind: 'draftInvalid' }
    added += change.insert.length
    removed += change.to - change.from
    if (added > REVIEW_COMPARE_TEXT_LIMIT * 2) return { kind: 'draftLimit' }
    previous = change
  }
  if (display.length - removed + added > REVIEW_COMPARE_TEXT_LIMIT) return { kind: 'draftLimit' }
  // Map all increasing offsets in one pass; CRLF occupies one displayed unit.
  let normalizedOffset = 0,
    rawOffset = 0
  function advance(to: number) {
    while (normalizedOffset < to) {
      rawOffset += raw[rawOffset] === '\r' && raw[rawOffset + 1] === '\n' ? 2 : 1
      normalizedOffset++
    }
    return rawOffset
  }
  let previousRaw = 0,
    previousDisplay = 0
  const rawParts: string[] = [],
    displayParts: string[] = []
  const lineBreak = insertionBreak(original)
  for (const change of changes) {
    const from = advance(change.from),
      to = advance(change.to)
    const shownBefore = display.slice(change.from, change.to)
    // An exact displayed no-op must not re-encode existing raw line breaks.
    const inserted =
      shownBefore === change.insert
        ? raw.slice(from, to)
        : change.insert.replace(/\n/g, () => lineBreak)
    rawParts.push(raw.slice(previousRaw, from), inserted)
    displayParts.push(display.slice(previousDisplay, change.from), change.insert)
    previousRaw = to
    previousDisplay = change.to
  }
  rawParts.push(raw.slice(previousRaw))
  displayParts.push(display.slice(previousDisplay))
  const draft = rawParts.join(''),
    expected = displayParts.join('')
  if (!draft.isWellFormed() || draft.includes('\0')) return { kind: 'draftInvalid' }
  if (textareaDisplayValue(draft) !== expected) return { kind: 'draftLineBreaks' }
  return textFits(draft) && textFits(expected)
    ? { kind: 'ready', draft, display: expected }
    : { kind: 'draftLimit' }
}
