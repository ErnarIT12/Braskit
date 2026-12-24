import { textareaDisplayValue } from '../../review-handoff/model.ts'
import { reviewComparisonFits as textFits } from '../agent/compare-review.ts'
import { validLiteral } from './find-literal.ts'

export const OPEN_DRAFT_SEARCH_LIMIT = 80
const SNIPPET_LIMIT = 120

export type SearchableDraft = { id: number; name: string; draft: string }
export type DraftHit<T extends SearchableDraft> = {
  file: T
  fileIndex: number
  start: number
  end: number
  line: number
  column: number
  snippet: string
}

/** A short, isolated display preview. Actual hit offsets always address the unchanged display. */
function preview(text: string, lineStart: number, start: number): string {
  const nextLine = text.indexOf('\n', start)
  const lineEnd = nextLine === -1 ? text.length : nextLine
  const from = Math.max(lineStart, start - 40)
  const to = Math.min(lineEnd, from + SNIPPET_LIMIT)
  const body = text
    .slice(from, to)
    .toWellFormed()
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '�')
  return (from > lineStart ? '…' : '') + body + (to < lineEnd ? '…' : '')
}

/** Only caller-owned drafts. Non-overlapping case-sensitive matches; stop at the 81st hit. */
export function searchOpenDrafts<T extends SearchableDraft>(
  files: readonly T[],
  query: string,
): { hits: DraftHit<T>[]; more: boolean } {
  const hits: DraftHit<T>[] = []
  if (!query || !validLiteral(query)) return { hits, more: false }
  for (const [fileIndex, file] of files.entries()) {
    if (!textFits(file.draft) || file.draft.includes('\0')) continue
    const text = textareaDisplayValue(file.draft)
    let line = 1
    let lineStart = 0
    let nextLine = text.indexOf('\n')
    let start = text.indexOf(query)
    while (start !== -1) {
      if (hits.length === OPEN_DRAFT_SEARCH_LIMIT) return { hits, more: true }
      while (nextLine !== -1 && nextLine < start) {
        line++
        lineStart = nextLine + 1
        nextLine = text.indexOf('\n', lineStart)
      }
      const end = start + query.length
      hits.push({
        file,
        fileIndex,
        start,
        end,
        line,
        column: start - lineStart + 1,
        snippet: preview(text, lineStart, start),
      })
      start = text.indexOf(query, end)
    }
  }
  return { hits, more: false }
}
