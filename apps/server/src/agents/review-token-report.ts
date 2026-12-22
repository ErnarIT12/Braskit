export type ReviewTokenReport =
  | { kind: 'reported'; inputTokens: number; outputTokens: number }
  | { kind: 'missing' | 'null' | 'malformed' }

// Defensive reporting bound, not a model quota or billing threshold.
const maxReviewTokenCount = 10_000_000
function isCount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= maxReviewTokenCount
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read the report from an already validated completed Responses object. */
export function readReviewTokenReport(response: Record<string, unknown>): ReviewTokenReport {
  if (!Object.hasOwn(response, 'usage')) return { kind: 'missing' }
  const usage = response.usage
  if (usage === null) return { kind: 'null' }
  if (
    !isRecord(usage) ||
    !Object.hasOwn(usage, 'input_tokens') ||
    !Object.hasOwn(usage, 'output_tokens')
  )
    return { kind: 'malformed' }

  const { input_tokens: inputTokens, output_tokens: outputTokens } = usage
  if (!isCount(inputTokens) || !isCount(outputTokens)) return { kind: 'malformed' }

  // Canonicalize JSON's negative zero, without coercing any other values.
  return {
    kind: 'reported',
    inputTokens: inputTokens === 0 ? 0 : inputTokens,
    outputTokens: outputTokens === 0 ? 0 : outputTokens,
  }
}
