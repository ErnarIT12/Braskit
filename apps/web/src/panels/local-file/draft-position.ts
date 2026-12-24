import { reviewComparisonFits as textFits } from '../agent/compare-review.ts'

export type DraftPosition = { line: number; column: number }
export type DraftRange = { start: number; end: number }

function validDisplay(display: string) {
  return (
    textFits(display) &&
    display.isWellFormed() &&
    !display.includes('\0') &&
    !display.includes('\r')
  )
}
function splitsCharacter(text: string, offset: number) {
  if (offset <= 0 || offset >= text.length) return false
  const left = text.charCodeAt(offset - 1)
  const right = text.charCodeAt(offset)
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff
}

/** One-based UTF-16 positions in the exact LF-normalized textarea value, not visual columns. */
export function draftPositionAt(display: string, offset: number): DraftPosition | null {
  if (
    !validDisplay(display) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > display.length ||
    splitsCharacter(display, offset)
  )
    return null
  let line = 1,
    column = 1
  for (let index = 0; index < offset; index++) {
    if (display[index] === '\n') {
      line++
      column = 1
    } else column++
  }
  return { line, column }
}

function positive(input: string): number | null {
  if (!/^[0-9]{1,5}$/.test(input)) return null
  const value = Number(input)
  return value >= 1 ? value : null
}

/** Line end+1 valid; do not clamp invalid line/column or split a surrogate pair. */
export function draftOffsetAt(
  display: string,
  lineText: string,
  columnText: string,
): number | null {
  if (!validDisplay(display)) return null
  const line = positive(lineText),
    column = positive(columnText)
  if (line === null || column === null || line > 400 || column > 20_001) return null
  let start = 0
  for (let current = 1; current < line; current++) {
    const newline = display.indexOf('\n', start)
    if (newline === -1) return null
    start = newline + 1
  }
  const newline = display.indexOf('\n', start)
  const end = newline === -1 ? display.length : newline
  const offset = start + column - 1
  return offset <= end && !splitsCharacter(display, offset) ? offset : null
}

export function sameDraftRange(left: DraftRange, right: DraftRange) {
  return left.start === right.start && left.end === right.end
}

/** Exact native selection bounds in a normalized displayed draft. */
export function validDraftRange(display: string, range: DraftRange): boolean {
  return (
    validDisplay(display) &&
    Number.isSafeInteger(range.start) &&
    Number.isSafeInteger(range.end) &&
    range.start >= 0 &&
    range.end >= range.start &&
    range.end <= display.length &&
    !splitsCharacter(display, range.start) &&
    !splitsCharacter(display, range.end)
  )
}
