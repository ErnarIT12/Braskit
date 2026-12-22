import { describe, expect, test } from 'vitest'
import { readReviewTokenReport } from './review-token-report.ts'

describe('Review token reports', () => {
  test('projects only reported counts, not raw usage fields or response identifiers', () => {
    const final = {
      id: 'fixture-response',
      usage: { input_tokens: 15, output_tokens: 7, total_tokens: 22, nested: { cache: 2 } },
    }
    expect(readReviewTokenReport(final)).toStrictEqual({
      kind: 'reported',
      inputTokens: 15,
      outputTokens: 7,
    })
  })

  test('distinguishes missing, null, and malformed while rejecting inherited fields', () => {
    expect(readReviewTokenReport({})).toStrictEqual({ kind: 'missing' })
    expect(readReviewTokenReport(Object.setPrototypeOf({}, { usage: null }))).toStrictEqual({
      kind: 'missing',
    })
    expect(readReviewTokenReport({ usage: null })).toStrictEqual({ kind: 'null' })
    for (const usage of [
      undefined,
      [],
      5,
      {},
      { input_tokens: 4 },
      Object.setPrototypeOf({}, { output_tokens: 1, input_tokens: 4 }),
    ]) {
      expect(readReviewTokenReport({ usage })).toStrictEqual({ kind: 'malformed' })
    }
  })

  test('accepts zero and the cap, normalizes -0, and does not invent missing counts', () => {
    expect(
      readReviewTokenReport({ usage: { input_tokens: -0, output_tokens: 10_000_000 } }),
    ).toStrictEqual({
      kind: 'reported',
      inputTokens: 0,
      outputTokens: 10_000_000,
    })
    for (const bad of [
      -1,
      -0.1,
      0.5,
      '3',
      true,
      null,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      10_000_001,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(
        readReviewTokenReport({ usage: { input_tokens: bad, output_tokens: 1 } }),
      ).toStrictEqual({ kind: 'malformed' })
      expect(
        readReviewTokenReport({ usage: { input_tokens: 1, output_tokens: bad } }),
      ).toStrictEqual({ kind: 'malformed' })
    }
  })
})
