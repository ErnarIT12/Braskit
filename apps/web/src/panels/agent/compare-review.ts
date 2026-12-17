export const REVIEW_COMPARE_TEXT_LIMIT = 20_000
export const REVIEW_COMPARE_LINE_LIMIT = 400

export type ReviewDiffLine = {
  kind: 'same' | 'removed' | 'added'
  text: string
}

function reviewLines(text: string) {
  if (text.length > REVIEW_COMPARE_TEXT_LIMIT) return null
  if (!text) return []
  const lines = text.split(/\r\n?|\n/)
  return lines.length <= REVIEW_COMPARE_LINE_LIMIT ? lines : null
}

export function reviewComparisonFits(text: string): boolean {
  return reviewLines(text) !== null
}

/** A bounded line comparison. Only line endings are normalized; whitespace stays literal. */
export function diffReview(original: string, reply: string): ReviewDiffLine[] | null {
  const before = reviewLines(original)
  const after = reviewLines(reply)
  if (!before || !after) return null
  const height = before.length
  const width = after.length + 1
  const lengths = new Uint16Array((height + 1) * width)
  for (let a = height - 1; a >= 0; a--) {
    for (let b = after.length - 1; b >= 0; b--) {
      const cell = a * width + b
      lengths[cell] =
        before[a] === after[b]
          ? 1 + lengths[cell + width + 1]!
          : Math.max(lengths[cell + width]!, lengths[cell + 1]!)
    }
  }
  const result: ReviewDiffLine[] = []
  let a = 0
  let b = 0
  while (a < height || b < after.length) {
    if (a < height && b < after.length && before[a] === after[b]) {
      result.push({ kind: 'same', text: before[a++]! })
      b++
    } else if (
      b === after.length ||
      (a < height && lengths[(a + 1) * width + b]! >= lengths[a * width + b + 1]!)
    ) {
      result.push({ kind: 'removed', text: before[a++]! })
    } else {
      result.push({ kind: 'added', text: after[b++]! })
    }
  }
  return result
}
