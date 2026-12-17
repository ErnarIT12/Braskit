import { z } from 'zod'
import {
  AgentItem,
  AgentRequestBody,
  AgentSession,
  AgentSessionId,
  AppliedConfig,
  ItemId,
  MessageDelivery,
  MessageId,
  RequestId,
  RequestResponse,
  TurnId,
} from './agents.ts'
import { AuthMode, Capabilities, ProviderId, ProviderStatus, QuotaSignal } from './providers.ts'
const nonneg = z.int().nonnegative()
// Event data is strict: a field the schema does not know is a mistake of whoever wrote the
// event. Old entries of the journal are parsed with these schemas when they are projected, so
// removing or renaming a field takes a new version of the event, or a conversion of old entries.
function event<T extends z.ZodRawShape>(shape: T) {
  return { version: 1, data: z.strictObject(shape) } as const
}
type ItemSchema = (typeof AgentItem.options)[number]
type ItemSchemaOf<K extends string> = Extract<ItemSchema, { shape: { kind: z.ZodLiteral<K> } }>
function itemOf<K extends AgentItem['kind'] & string>(kind: K): ItemSchemaOf<K> {
  const found = AgentItem.options.find((option) => option.shape.kind.value === kind)
  if (!found) throw Error('No agent item of kind ' + kind)
  return found as ItemSchemaOf<K>
}
const userMessage = itemOf('user_message')
const assistantText = itemOf('assistant_text')
const thinking = itemOf('thinking')
const toolCall = itemOf('tool_call')
const notice = itemOf('notice')
const turnEnd = itemOf('turn_end')
// An event with an item names its session twice, and both must agree.
const sameSession = (data: { sessionId: string; item: { sessionId: string } }) =>
  data.item.sessionId === data.sessionId
const otherSession = {
  path: ['item', 'sessionId'],
  message: 'The item must belong to the session of the event',
}
const sessionRef = { sessionId: AgentSessionId }
const providerRef = { providerId: ProviderId }
// Events of the stream `agent:<sessionId>`. Every event names its session. The time of
// an event is the time it was recorded: it is not repeated in the data. The status, the
// queue size, the usage and the preview of a session follow from the events, while the
// ids and sequence numbers of the new items are chosen when the event is decided.
export const AgentEvents = {
  'agent.session_created': event({
    ...sessionRef,
    ...AgentSession.pick({
      projectId: true,
      provider: true,
      capabilities: true,
      cwd: true,
      title: true,
      requested: true,
    }).shape,
  }),
  'agent.session_renamed': event({ ...sessionRef, title: AgentSession.shape.title }),
  'agent.session_deleted': event(sessionRef),
  // The whole requested configuration after the change, not only what was asked to change.
  'agent.session_configured': event({ ...sessionRef, requested: AgentSession.shape.requested }),
  'agent.session_ready': event({
    ...sessionRef,
    providerSessionId: z.string().min(1).max(200),
    applied: AppliedConfig,
  }),
  // Only the fields the provider reported; the others keep what the session had.
  'agent.config_applied': event({ ...sessionRef, applied: AppliedConfig.partial() }),
  'agent.session_failed': event({
    ...sessionRef,
    ...AgentSession.shape.lastError.unwrap().shape,
  }),
  'agent.stop_requested': event({ ...sessionRef, stopId: z.uuid().optional() }),
  'agent.session_stopped': event({
    ...sessionRef,
    reason: z.enum(['user', 'shutdown', 'idle', 'replaced']),
  }),
  'agent.session_recovered': event(sessionRef),
  // The item is the stored copy of the message: it has the id of the message, the delivery
  // it got and its place in the queue.
  'agent.message_submitted': {
    version: 1,
    data: z.strictObject({ ...sessionRef, item: userMessage }).refine(sameSession, otherSession),
  },
  // `turnId` is given when the message becomes the message of a new turn.
  'agent.message_delivery': event({
    ...sessionRef,
    messageId: MessageId,
    // A message is only queued when it is submitted, and never goes back to the queue.
    delivery: MessageDelivery.exclude(['queued']),
    reason: userMessage.shape.deliveryReason,
    turnId: TurnId.optional(),
  }),
  'agent.queue_paused': event(sessionRef),
  'agent.queue_resumed': event(sessionRef),
  'agent.turn_started': event({ ...sessionRef, turnId: TurnId }),
  'agent.turn_stalled': event({
    ...sessionRef,
    turnId: TurnId,
    phase: AgentSession.shape.stalled.unwrap().shape.phase,
    silentForMs: nonneg,
  }),
  'agent.turn_unstalled': event({ ...sessionRef, turnId: TurnId }),
  'agent.interrupt_requested': event({ ...sessionRef, turnId: TurnId }),
  // Closes the turn and adds its `turn_end` item. `usage` is null when the provider did
  // not report the usage of this turn alone; `totalCostUsd` is the total of the session.
  'agent.turn_completed': event({
    ...sessionRef,
    turnId: TurnId,
    itemId: ItemId,
    seq: nonneg,
    outcome: turnEnd.shape.outcome,
    durationMs: turnEnd.shape.durationMs,
    usage: turnEnd.shape.usage,
    totalCostUsd: turnEnd.shape.costUsd,
    error: turnEnd.shape.error,
  }),
  // Items of the provider only. A user message comes with `agent.message_submitted`, a
  // request with `agent.request_opened` and the end of a turn with `agent.turn_completed`.
  'agent.item_added': {
    version: 1,
    data: z
      .strictObject({
        ...sessionRef,
        item: z.discriminatedUnion('kind', [assistantText, thinking, toolCall, notice]),
      })
      .refine(sameSession, otherSession),
  },
  'agent.tool_completed': event({
    ...sessionRef,
    itemId: ItemId,
    status: toolCall.shape.status.exclude(['running']),
    output: toolCall.shape.output,
    truncated: toolCall.shape.truncated,
  }),
  // Adds the `request` item with this id and sequence number and the request of the person.
  'agent.request_opened': event({
    ...sessionRef,
    requestId: RequestId,
    itemId: ItemId,
    seq: nonneg,
    turnId: TurnId.nullable(),
    body: AgentRequestBody,
  }),
  'agent.request_answered': event({
    ...sessionRef,
    requestId: RequestId,
    response: RequestResponse,
  }),
  'agent.request_closed': event({
    ...sessionRef,
    requestId: RequestId,
    status: z.enum(['resolved', 'expired', 'cancelled']),
  }),
} as const
// Events of the stream `provider:<providerId>`.
export const ProviderEvents = {
  'provider.registered': event({ ...providerRef, capabilities: Capabilities }),
  'provider.configured': event({
    ...providerRef,
    executablePath: z.string().min(1).max(4096).nullable(),
  }),
  'provider.auth_mode_set': event({ ...providerRef, authMode: AuthMode }),
  'provider.probe_requested': event(providerRef),
  'provider.status_observed': event({ ...providerRef, status: ProviderStatus }),
  'provider.quota_observed': event({ ...providerRef, signal: QuotaSignal }),
} as const
export type AgentEventName = keyof typeof AgentEvents
export type ProviderEventName = keyof typeof ProviderEvents
