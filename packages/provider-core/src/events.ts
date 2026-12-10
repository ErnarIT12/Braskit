import {
  AgentRequestBody,
  AppliedConfig,
  QuotaSignal,
  TurnOutcome,
  TurnUsage,
} from '@braskit/contracts'
import { z } from 'zod'

const key = z.string().min(1).max(200)
const name = z.string().max(120)
const preview = z.string().max(16_384)
const message = z.string().max(1000)
const blockKind = z.enum(['text', 'thinking'])
const duration = z.int().nonnegative().nullable()

export const ProviderErrorCode = z.enum([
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
])
export type ProviderErrorCode = z.infer<typeof ProviderErrorCode>

const [approval, question, plan] = AgentRequestBody.options

// A request as a provider knows it: the id of the tool call item is given by the application,
// which finds it by the `toolCallKey` of the event.
export const ProviderRequestBody = z.discriminatedUnion('type', [
  approval.omit({ toolCallItemId: true }).strict(),
  question.strict(),
  plan.strict(),
])
export type ProviderRequestBody = z.infer<typeof ProviderRequestBody>

// What a provider session reports. The runtime checks every event against this schema and
// drops the ones that fail it, so an adapter has to fit its strings into the limits (see
// `truncateUtf16`) before it sends them. A dropped `request_opened` leaves the agent waiting
// for an answer that nobody can give: an adapter that cannot fit a request denies it instead.
export const ProviderEvent = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('session_ready'),
    providerSessionId: key,
    applied: AppliedConfig.strict(),
  }),
  z.strictObject({ type: z.literal('turn_started') }),
  z.strictObject({
    type: z.literal('message_accepted'),
    messageIds: z.array(z.uuid()).min(1).max(64),
  }),
  z.strictObject({
    type: z.literal('text_delta'),
    blockKey: key,
    kind: blockKind,
    text: z.string().min(1).max(65_536),
    parentToolCallKey: key.nullable(),
  }),
  z.strictObject({
    type: z.literal('block_completed'),
    blockKey: key,
    kind: blockKind,
    text: z.string().max(200_000),
    parentToolCallKey: key.nullable(),
  }),
  z.strictObject({
    type: z.literal('tool_started'),
    toolCallKey: key,
    name,
    title: z.string().max(300).nullable(),
    input: preview,
    truncated: z.boolean(),
    parentToolCallKey: key.nullable(),
  }),
  z.strictObject({ type: z.literal('tool_progress'), toolCallKey: key, elapsedMs: duration }),
  z.strictObject({
    type: z.literal('tool_completed'),
    toolCallKey: key,
    status: z.enum(['ok', 'error', 'denied', 'cancelled']),
    output: preview.nullable(),
    truncated: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('request_opened'),
    requestKey: key,
    toolCallKey: key.nullable(),
    body: ProviderRequestBody,
  }),
  z.strictObject({
    type: z.literal('request_cancelled'),
    requestKey: key,
    reason: z.string().max(200),
  }),
  z.strictObject({
    type: z.literal('turn_completed'),
    outcome: TurnOutcome,
    durationMs: duration,
    usage: TurnUsage.strict().nullable(),
    // The total of the session, not of this turn.
    totalCostUsd: z.number().nonnegative().nullable(),
    error: z.strictObject({ code: ProviderErrorCode, message }).nullable(),
  }),
  z.strictObject({
    type: z.literal('rate_limit'),
    signal: QuotaSignal.omit({ observedAt: true }).strict(),
  }),
  // Only the fields the provider reports; the others keep what they were.
  z.strictObject({ type: z.literal('config_applied'), applied: AppliedConfig.partial().strict() }),
  z.strictObject({
    type: z.literal('notice'),
    level: z.enum(['info', 'warning', 'error']),
    code: z.string().max(64),
    message,
    data: z.json().nullable(),
  }),
  z.strictObject({
    type: z.literal('session_error'),
    code: ProviderErrorCode,
    message,
    retryable: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('session_closed'),
    reason: z.enum(['requested', 'exited', 'crashed']),
  }),
])
export type ProviderEvent = z.infer<typeof ProviderEvent>

// Cuts to at most `max` UTF-16 code units, the unit the schema limits count, without leaving
// half of a surrogate pair at the end.
export function truncateUtf16(text: string, max: number): { text: string; truncated: boolean } {
  if (max <= 0) return { text: '', truncated: text.length > 0 }
  if (text.length <= max) return { text, truncated: false }
  const last = text.charCodeAt(max - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max
  return { text: text.slice(0, end), truncated: true }
}
