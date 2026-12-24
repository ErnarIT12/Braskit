import { reviewComparisonFits as textFits } from '../panels/agent/compare-review.ts'
import type { TextSelection } from './model.ts'
import { rawTextareaOffset, textareaDisplayValue } from './selection-text.ts'

export const MAX_REPLACEMENT_TEXT = 8_000

/** Selected fragments are literal and visible. Only LF and tab are allowed as controls. */
export function validReplacementText(text: string): boolean {
  return (
    text.length <= MAX_REPLACEMENT_TEXT &&
    text.trim().length > 0 &&
    text.isWellFormed() &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}]/u.test(
      text.replace(/[ \n\t]/g, ''),
    )
  )
}

export function selectedReplacementText(
  raw: string,
  displayed: string,
  start: number,
  end: number,
): TextSelection | null {
  if (
    !textFits(raw) ||
    !raw.isWellFormed() ||
    raw.includes('\0') ||
    displayed !== textareaDisplayValue(raw) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > displayed.length ||
    end - start > MAX_REPLACEMENT_TEXT
  )
    return null
  const text = displayed.slice(start, end)
  return validReplacementText(text) ? { start, end, text } : null
}

export type ReplacementResult =
  | { kind: 'ready'; draft: string }
  | { kind: 'invalid' | 'limit' | 'lineBreaks' | 'unchanged' }

/** Splice only the exact selected displayed fragment; unselected raw units remain identical. */
export function proposeReplacement(
  raw: string,
  displayed: string,
  selection: TextSelection,
  replacement: string,
): ReplacementResult {
  const current = selectedReplacementText(raw, displayed, selection.start, selection.end)
  if (!current || current.text !== selection.text || !validReplacementText(replacement))
    return { kind: 'invalid' }
  if (current.text === replacement) return { kind: 'unchanged' }
  const start = rawTextareaOffset(raw, current.start)
  const end = rawTextareaOffset(raw, current.end)
  const next = raw.slice(0, start) + replacement + raw.slice(end)
  if (!next.isWellFormed() || next.includes('\0')) return { kind: 'invalid' }
  const expected = displayed.slice(0, current.start) + replacement + displayed.slice(current.end)
  if (textareaDisplayValue(next) !== expected) return { kind: 'lineBreaks' }
  return textFits(next) ? { kind: 'ready', draft: next } : { kind: 'limit' }
}
