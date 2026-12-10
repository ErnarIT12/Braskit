import { AgentRequestBody } from '@braskit/contracts'
import { describe, expect, test } from 'vitest'
import { ProviderEvent, ProviderRequestBody, truncateUtf16 } from './events.ts'

const messageId = '2f1c6c3e-8f0a-4d57-9b1d-3a5e7c9b0d11'
const applied = {
  model: 'model-a',
  effort: 'high',
  permissionMode: 'default',
  authSource: 'api_key',
  agentVersion: '1.0.0',
}
const approval = {
  type: 'approval',
  toolName: 'Bash',
  title: null,
  description: null,
  input: '{}',
  reason: null,
  blockedPath: null,
  canAllowForSession: true,
  defaultDeny: false,
}
const question = {
  type: 'question',
  questions: [
    {
      question: 'Which one?',
      header: 'Choice',
      multiSelect: false,
      options: [
        { label: 'A', description: 'First', preview: null },
        { label: 'B', description: 'Second', preview: null },
      ],
    },
  ],
}
const plan = { type: 'plan', plan: 'Do it', suggestedModes: ['default'] }
const usage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }
const signal = { status: 'allowed', window: null, utilization: 0.5, resetsAt: null }

const samples = {
  session_ready: { type: 'session_ready', providerSessionId: 's-1', applied },
  turn_started: { type: 'turn_started' },
  message_accepted: { type: 'message_accepted', messageIds: [messageId] },
  text_delta: {
    type: 'text_delta',
    blockKey: 'm:0',
    kind: 'text',
    text: 'a',
    parentToolCallKey: null,
  },
  block_completed: {
    type: 'block_completed',
    blockKey: 'm:1',
    kind: 'thinking',
    text: '',
    parentToolCallKey: 't-0',
  },
  tool_started: {
    type: 'tool_started',
    toolCallKey: 't-1',
    name: 'Bash',
    title: null,
    input: '{}',
    truncated: false,
    parentToolCallKey: null,
  },
  tool_progress: { type: 'tool_progress', toolCallKey: 't-1', elapsedMs: null },
  tool_completed: {
    type: 'tool_completed',
    toolCallKey: 't-1',
    status: 'ok',
    output: null,
    truncated: false,
  },
  request_opened: { type: 'request_opened', requestKey: 'r-1', toolCallKey: null, body: approval },
  request_cancelled: { type: 'request_cancelled', requestKey: 'r-1', reason: 'aborted' },
  turn_completed: {
    type: 'turn_completed',
    outcome: 'success',
    durationMs: 10,
    usage,
    totalCostUsd: 0.25,
    error: null,
  },
  rate_limit: { type: 'rate_limit', signal },
  config_applied: { type: 'config_applied', applied: { model: 'model-b' } },
  notice: {
    type: 'notice',
    level: 'warning',
    code: 'api_retry',
    message: 'Retrying',
    data: { delayMs: 5 },
  },
  session_error: { type: 'session_error', code: 'crashed', message: 'Gone', retryable: true },
  session_closed: { type: 'session_closed', reason: 'exited' },
}

const accepts = (value: unknown) => ProviderEvent.safeParse(value).success

describe('ProviderEvent', () => {
  test('has a sample for every variant', () => {
    const types = ProviderEvent.options.map((option) => option.shape.type.value)
    expect(Object.keys(samples).sort()).toEqual([...types].sort())
  })

  test.each(Object.entries(samples))('accepts %s', (_, sample) => {
    expect(ProviderEvent.parse(sample)).toEqual(sample)
  })

  test.each(Object.entries(samples))('rejects an unknown field in %s', (_, sample) => {
    expect(accepts({ ...sample, extra: 1 })).toBe(false)
  })

  test.each([
    ['applied of session_ready', { ...samples.session_ready, applied: { ...applied, extra: 1 } }],
    ['applied of config_applied', { type: 'config_applied', applied: { extra: 1 } }],
    ['an approval body', { ...samples.request_opened, body: { ...approval, extra: 1 } }],
    ['a question body', { ...samples.request_opened, body: { ...question, extra: 1 } }],
    ['a plan body', { ...samples.request_opened, body: { ...plan, extra: 1 } }],
    ['usage', { ...samples.turn_completed, usage: { ...usage, extra: 1 } }],
    [
      'a turn error',
      { ...samples.turn_completed, error: { code: 'crashed', message: 'x', extra: 1 } },
    ],
    ['a rate limit signal', { type: 'rate_limit', signal: { ...signal, extra: 1 } }],
  ])('rejects an unknown field in %s', (_, event) => {
    expect(accepts(event)).toBe(false)
  })

  // The values are written out, so that one that disappears from a schema is noticed.
  const codes = [
    'not_installed',
    'executable_invalid',
    'cli_too_old',
    'auth_required',
    'api_key_missing',
    'shell_missing',
    'spawn_failed',
    'stream_closed',
    'crashed',
    'protocol',
    'session_busy',
    'session_closed',
    'unknown_request',
    'response_mismatch',
    'unknown',
  ]
  test.each(codes)('accepts the error code %s', (code) => {
    expect(accepts({ ...samples.session_error, code })).toBe(true)
    const error = { code, message: 'x' }
    expect(accepts({ ...samples.turn_completed, error })).toBe(true)
  })

  test.each(['ok', 'error', 'denied', 'cancelled'])('accepts a %s tool', (status) => {
    expect(accepts({ ...samples.tool_completed, status })).toBe(true)
  })

  test.each(['requested', 'exited', 'crashed'])('accepts a session closed as %s', (reason) => {
    expect(accepts({ ...samples.session_closed, reason })).toBe(true)
  })

  test.each(['info', 'warning', 'error'])('accepts a notice of level %s', (level) => {
    expect(accepts({ ...samples.notice, level })).toBe(true)
  })

  test.each(['success', 'interrupted', 'failed'])('accepts a turn that ended %s', (outcome) => {
    expect(accepts({ ...samples.turn_completed, outcome })).toBe(true)
  })

  test('rejects the fields the runtime adds itself', () => {
    const body = { ...approval, toolCallItemId: null }
    expect(accepts({ ...samples.request_opened, body })).toBe(false)
    const observedAt = '2026-01-01T00:00:00.000Z'
    expect(accepts({ type: 'rate_limit', signal: { ...signal, observedAt } })).toBe(false)
  })

  test('rejects an empty text delta', () => {
    expect(accepts({ ...samples.text_delta, text: '' })).toBe(false)
  })

  test.each([
    ['an unknown type', { type: 'unknown' }],
    ['an unknown error code', { ...samples.session_error, code: 'oops' }],
    ['a message id that is not a uuid', { type: 'message_accepted', messageIds: ['m-1'] }],
    ['no message ids', { type: 'message_accepted', messageIds: [] }],
    ['a negative elapsed time', { ...samples.tool_progress, elapsedMs: -1 }],
    ['a fractional duration', { ...samples.turn_completed, durationMs: 1.5 }],
    ['a negative total cost', { ...samples.turn_completed, totalCostUsd: -1 }],
    ['notice data that is not JSON', { ...samples.notice, data: { at: () => 1 } }],
  ])('rejects %s', (_, event) => {
    expect(accepts(event)).toBe(false)
  })

  const x = (length: number) => 'x'.repeat(length)
  const ids = (length: number) => Array.from({ length }, () => messageId)
  const turnError = (message: string) => ({
    ...samples.turn_completed,
    error: { code: 'crashed', message },
  })
  test.each<[string, number, (length: number) => unknown]>([
    ['providerSessionId', 200, (n) => ({ ...samples.session_ready, providerSessionId: x(n) })],
    ['messageIds', 64, (n) => ({ type: 'message_accepted', messageIds: ids(n) })],
    ['blockKey', 200, (n) => ({ ...samples.text_delta, blockKey: x(n) })],
    ['delta text', 65_536, (n) => ({ ...samples.text_delta, text: x(n) })],
    ['block text', 200_000, (n) => ({ ...samples.block_completed, text: x(n) })],
    ['parentToolCallKey', 200, (n) => ({ ...samples.text_delta, parentToolCallKey: x(n) })],
    ['toolCallKey', 200, (n) => ({ ...samples.tool_progress, toolCallKey: x(n) })],
    ['tool name', 120, (n) => ({ ...samples.tool_started, name: x(n) })],
    ['tool title', 300, (n) => ({ ...samples.tool_started, title: x(n) })],
    ['tool input', 16_384, (n) => ({ ...samples.tool_started, input: x(n) })],
    ['tool output', 16_384, (n) => ({ ...samples.tool_completed, output: x(n) })],
    ['requestKey', 200, (n) => ({ ...samples.request_cancelled, requestKey: x(n) })],
    ['request toolCallKey', 200, (n) => ({ ...samples.request_opened, toolCallKey: x(n) })],
    ['cancel reason', 200, (n) => ({ ...samples.request_cancelled, reason: x(n) })],
    ['turn error message', 1000, (n) => turnError(x(n))],
    ['notice code', 64, (n) => ({ ...samples.notice, code: x(n) })],
    ['notice message', 1000, (n) => ({ ...samples.notice, message: x(n) })],
    ['session error message', 1000, (n) => ({ ...samples.session_error, message: x(n) })],
  ])('limits %s to %i', (_, max, event) => {
    expect(accepts(event(max))).toBe(true)
    expect(accepts(event(max + 1))).toBe(false)
  })

  test.each([
    ['providerSessionId', { ...samples.session_ready, providerSessionId: '' }],
    ['blockKey', { ...samples.text_delta, blockKey: '' }],
    ['toolCallKey', { ...samples.tool_progress, toolCallKey: '' }],
    ['requestKey', { ...samples.request_cancelled, requestKey: '' }],
  ])('rejects an empty %s', (_, event) => {
    expect(accepts(event)).toBe(false)
  })
})

describe('ProviderRequestBody', () => {
  test('has every kind of request the contracts have', () => {
    const kinds = (union: { options: readonly { shape: { type: { value: string } } }[] }) =>
      union.options.map((option) => option.shape.type.value)
    expect(kinds(ProviderRequestBody)).toEqual(kinds(AgentRequestBody))
  })

  test.each([approval, question, plan])('accepts a $type request', (body) => {
    expect(ProviderRequestBody.parse(body)).toEqual(body)
  })
})

describe('truncateUtf16', () => {
  test.each([
    ['a😀', 2, 'a', true],
    ['a😀', 3, 'a😀', false],
    ['😀b', 2, '😀', true],
    ['😀', 1, '', true],
    ['abc', 2, 'ab', true],
    ['abc', 3, 'abc', false],
    ['abc', 0, '', true],
    ['', 0, '', false],
    ['abc', -1, '', true],
    ['', -1, '', false],
    // The first and the last high surrogate, and the character before the first.
    ['\uD7FFa', 1, '\uD7FF', true],
    ['\uD800\uDC00', 1, '', true],
    ['\uDBFF\uDFFF', 1, '', true],
  ])('cuts %j at %i', (text, max, expected, truncated) => {
    expect(truncateUtf16(text, max)).toEqual({ text: expected, truncated })
  })
})
