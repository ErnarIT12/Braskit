import { textareaDisplayValue } from '../../review-handoff/model.ts'
import { reviewComparisonFits as textFits } from '../agent/compare-review.ts'

export const FIND_LITERAL_LIMIT = 256
export type LiteralMatch = { start: number; end: number }

export function validLiteral(value: string): boolean {
  return (
    value.length <= FIND_LITERAL_LIMIT &&
    value.isWellFormed() &&
    !value.includes('\0') &&
    !value.includes('\r') &&
    !value.includes('\n')
  )
}

export function sameMatch(a: LiteralMatch, b: LiteralMatch): boolean {
  return a.start === b.start && a.end === b.end
}

/** Non-overlapping, case-sensitive literal matches in the textarea's normalized value. */
export function findLiteralMatches(draft: string, query: string): LiteralMatch[] {
  if (!query || !validLiteral(query) || !textFits(draft) || draft.includes('\0')) return []
  const displayed = textareaDisplayValue(draft)
  const matches: LiteralMatch[] = []
  let start = displayed.indexOf(query)
  while (start !== -1) {
    const end = start + query.length
    matches.push({ start, end })
    start = displayed.indexOf(query, end)
  }
  return matches
}

export function stepLiteralMatch(
  matches: readonly LiteralMatch[],
  selection: LiteralMatch,
  direction: 1 | -1,
): LiteralMatch | null {
  if (!matches.length) return null
  const selected = matches.findIndex((match) => sameMatch(match, selection))
  if (selected !== -1)
    return matches[(selected + direction + matches.length) % matches.length] ?? null
  if (direction === 1)
    return matches.find((match) => match.start >= selection.end) ?? matches[0] ?? null
  return matches.findLast((match) => match.end <= selection.start) ?? matches.at(-1) ?? null
}

/** Translate a displayed UTF-16 offset without changing any unselected raw line endings. */
function rawOffset(draft: string, displayed: number): number {
  let index = 0
  for (let offset = 0; offset < displayed; offset++) {
    index += draft[index] === '\r' && draft[index + 1] === '\n' ? 2 : 1
  }
  return index
}

export function replaceLiteralMatch(
  draft: string,
  displayed: string,
  query: string,
  replacement: string,
  match: LiteralMatch,
): { kind: 'ready'; draft: string } | { kind: 'invalid' | 'limit' | 'lineBreaks' } {
  if (
    displayed !== textareaDisplayValue(draft) ||
    !validLiteral(replacement) ||
    !findLiteralMatches(draft, query).some((item) => sameMatch(item, match))
  )
    return { kind: 'invalid' }
  const start = rawOffset(draft, match.start)
  const end = rawOffset(draft, match.end)
  const next = draft.slice(0, start) + replacement + draft.slice(end)
  if (!next.isWellFormed() || next.includes('\0')) return { kind: 'invalid' }
  // Deleting text between a bare CR and LF would fuse two untouched line breaks.
  const expected = displayed.slice(0, match.start) + replacement + displayed.slice(match.end)
  if (textareaDisplayValue(next) !== expected) return { kind: 'lineBreaks' }
  return textFits(next) ? { kind: 'ready', draft: next } : { kind: 'limit' }
}
