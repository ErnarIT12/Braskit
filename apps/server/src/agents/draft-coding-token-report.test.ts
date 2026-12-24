import assert from 'node:assert/strict'
import { test } from 'vitest'
import { readDraftCodingTokenReport } from './draft-coding-token-report.ts'

const unavailable = { kind: 'unavailable' }
const completed = (usage: unknown) => ({
  status: 'completed',
  usage,
  error: null,
  incomplete_details: null,
})

test('reads only the two measured token fields from a completed response, without adding detail or total', () => {
  assert.deepEqual(
    readDraftCodingTokenReport(
      completed({
        input_tokens: 11,
        output_tokens: 2,
        total_tokens: 13,
        input_tokens_details: { cached_tokens: 10 },
        output_tokens_details: { reasoning_tokens: 1 },
      }),
    ),
    { kind: 'reported', inputTokens: 11, outputTokens: 2 },
  )
  assert.deepEqual(readDraftCodingTokenReport(completed({ input_tokens: -0, output_tokens: 0 })), {
    kind: 'reported',
    inputTokens: 0,
    outputTokens: 0,
  })
  assert.deepEqual(
    readDraftCodingTokenReport(
      completed({
        input_tokens: 10_000_000,
        output_tokens: 10_000_000,
        total_tokens: 20_000_000,
      }),
    ),
    { kind: 'reported', inputTokens: 10_000_000, outputTokens: 10_000_000 },
  )
})

test('invalid, incomplete and absent usage is unavailable rather than a zero or failure', () => {
  const counts = { input_tokens: 11, output_tokens: 2 }
  for (const response of [
    undefined,
    null,
    { status: 'completed' },
    { ...completed(counts), status: 'incomplete' },
    { ...completed(counts), status: 'failed' },
    { ...completed(counts), error: { message: 'private' } },
    { ...completed(counts), incomplete_details: {} },
    completed(null),
    completed([]),
    completed({}),
    completed({ input_tokens: 11 }),
    completed({ input_tokens: '11', output_tokens: 2 }),
    completed({ input_tokens: -1, output_tokens: 2 }),
    completed({ input_tokens: 11, output_tokens: 0.5 }),
    completed({ input_tokens: Infinity, output_tokens: 2 }),
    completed({ input_tokens: 11, output_tokens: Number.NaN }),
    completed({ input_tokens: Number.MAX_SAFE_INTEGER + 1, output_tokens: 2 }),
    completed({ input_tokens: 10_000_001, output_tokens: 2 }),
    completed({ ...counts, total_tokens: 12 }),
    completed({ ...counts, total_tokens: '13' }),
    completed({ ...counts, total_tokens: null }),
    completed(Object.create(counts)),
    {
      status: 'completed',
      get usage() {
        throw new Error('private detail')
      },
    },
  ]) {
    assert.deepEqual(readDraftCodingTokenReport(response), unavailable)
  }
})
