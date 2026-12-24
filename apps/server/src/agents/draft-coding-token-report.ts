import type { DraftCodingStageUsage } from '@braskit/contracts'
import { readReviewTokenReport } from './review-token-report.ts'

const unavailable: DraftCodingStageUsage = Object.freeze({ kind: 'unavailable' })

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Only after validation of a completed Responses tool call; malformed usage is not a tool failure. */
export function readDraftCodingTokenReport(value: unknown): DraftCodingStageUsage {
  try {
    if (
      !record(value) ||
      value.status !== 'completed' ||
      (value.error !== undefined && value.error !== null) ||
      (value.incomplete_details !== undefined && value.incomplete_details !== null)
    )
      return unavailable
    // Same independent safe numeric field validation as the existing Responses Review.
    const report = readReviewTokenReport(value)
    if (report.kind !== 'reported' || !record(value.usage)) return unavailable
    // The optional total, if present, must agree with the two measured fields.
    if (
      Object.hasOwn(value.usage, 'total_tokens') &&
      value.usage.total_tokens !== report.inputTokens + report.outputTokens
    )
      return unavailable
    // Cached/ reasoning breakdowns are subsets, not additional usage or a bill.
    return report
  } catch {
    return unavailable
  }
}
