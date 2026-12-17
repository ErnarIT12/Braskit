import {
  AGENT_ITEMS_COLLECTION,
  AGENT_REQUESTS_COLLECTION,
  AgentEvents,
  AgentItem,
  AgentRequestBody,
  type AgentSession,
  AgentSessionId,
  AppliedConfig,
  ItemId,
  type MessageDelivery,
  MessageId,
  RequestId,
  TurnId,
} from '@braskit/contracts'
import { z } from 'zod'
import {
  command,
  type CommandSpec,
  type Decision,
  type EffectRequest,
  type NewEvent,
  type ReadModel,
} from '../types.ts'
import { findMessage, nextQueued, startQueuedTurn, type UserMessageItem } from './queue.ts'
import { AGENT_COMMANDS, agentEvent, findSession } from './sessions.ts'
import { expireRequests, findRequest } from './requests.ts'

// An observation carries what its event records, so both have the same limits.
const sessionReady = AgentEvents['agent.session_ready'].data.shape
const toolCompleted = AgentEvents['agent.tool_completed'].data.shape
const turnCompleted = AgentEvents['agent.turn_completed'].data.shape
const turnStalled = AgentEvents['agent.turn_stalled'].data.shape
const sessionFailed = AgentEvents['agent.session_failed'].data.shape
// Only the items a provider makes. A tool call is added while it runs and finished later.
const providerItem = AgentEvents['agent.item_added'].data.shape.item.refine(
  (item) => item.kind !== 'tool_call' || item.status === 'running',
)

// What the server learns from a provider. The core decides what it means for the session.
export const Observation = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ready'),
    providerSessionId: sessionReady.providerSessionId,
    applied: sessionReady.applied,
  }),
  z.object({ type: z.literal('delivered'), messageId: MessageId }),
  z.object({ type: z.literal('accepted'), messageIds: z.array(MessageId).min(1).max(64) }),
  z.object({
    type: z.literal('delivery_failed'),
    messageId: MessageId,
    reason: z.string().max(200),
  }),
  z.object({ type: z.literal('turn_started'), turnId: TurnId }),
  // The runtime chooses the id of an item, the core its place in the transcript.
  z.object({ type: z.literal('item'), item: providerItem }),
  z.object({
    type: z.literal('tool_completed'),
    itemId: toolCompleted.itemId,
    status: toolCompleted.status,
    output: toolCompleted.output,
    truncated: toolCompleted.truncated,
  }),
  z.object({
    type: z.literal('request_opened'),
    turnId: TurnId,
    requestId: RequestId,
    itemId: ItemId,
    body: AgentRequestBody,
  }),
  z.object({
    type: z.literal('request_closed'),
    turnId: TurnId,
    requestId: RequestId,
    status: AgentEvents['agent.request_closed'].data.shape.status,
  }),
  z.object({
    type: z.literal('turn_completed'),
    turnId: TurnId,
    outcome: turnCompleted.outcome,
    durationMs: turnCompleted.durationMs,
    usage: turnCompleted.usage,
    totalCostUsd: turnCompleted.totalCostUsd,
    error: turnCompleted.error,
  }),
  z.object({
    type: z.literal('stalled'),
    turnId: TurnId,
    phase: turnStalled.phase,
    silentForMs: turnStalled.silentForMs,
  }),
  z.object({ type: z.literal('unstalled'), turnId: TurnId }),
  z.object({ type: z.literal('config_applied'), applied: AppliedConfig.partial() }),
  z.object({
    type: z.literal('failed'),
    turnId: TurnId,
    code: sessionFailed.code,
    message: sessionFailed.message,
    retryable: sessionFailed.retryable,
  }),
  z.object({
    type: z.literal('stopped'),
    turnId: TurnId.nullable(),
    stopId: z.uuid().optional(),
    reason: AgentEvents['agent.session_stopped'].data.shape.reason,
  }),
])
export type Observation = z.infer<typeof Observation>

const observePayload = z
  .strictObject({ sessionId: AgentSessionId, observation: Observation })
  .refine(
    ({ sessionId, observation }) =>
      observation.type !== 'item' || observation.item.sessionId === sessionId,
    { path: ['observation', 'item', 'sessionId'], message: 'The item is of another session' },
  )
export type ObservePayload = z.infer<typeof observePayload>

type Completion = Omit<Extract<Observation, { type: 'turn_completed' }>, 'type' | 'turnId'>

const accept = (events: NewEvent[] = [], effects: EffectRequest[] = []): Decision => ({
  kind: 'accept',
  events,
  effects,
})

function deliveryChange(
  message: UserMessageItem,
  delivery: Exclude<MessageDelivery, 'queued'>,
  reason: string | null = null,
) {
  const { sessionId, messageId } = message
  return agentEvent('agent.message_delivery', { sessionId, messageId, delivery, reason })
}
const isOnTheWay = (message: UserMessageItem) =>
  message.delivery === 'sending' || message.delivery === 'sent'
// A message of this session that the provider has not accepted or refused yet.
function messageOnTheWay(read: ReadModel, sessionId: string, messageId: string) {
  const message = findMessage(read, messageId)
  return message?.sessionId === sessionId && isOnTheWay(message) ? message : null
}
function messagesOfTurn(read: ReadModel, sessionId: string, turnId: string): UserMessageItem[] {
  return read
    .listWhere(AGENT_ITEMS_COLLECTION, { sessionId, turnId })
    .map((row) => AgentItem.parse(row))
    .filter((item) => item.kind === 'user_message')
}
// An empty queue has nothing to hold back.
function pause({ id: sessionId, queue }: AgentSession): NewEvent[] {
  return queue.count && !queue.paused ? [agentEvent('agent.queue_paused', { sessionId })] : []
}

// Ends the active turn. A message of the turn that the provider did not accept by now has
// not reached it; `failed` names the one whose failure is already recorded.
function closeTurn(
  read: ReadModel,
  session: AgentSession,
  turnId: string,
  completion: Completion,
  newId: () => string,
  failed?: string,
  failAccepted = false,
): NewEvent[] {
  const lost = messagesOfTurn(read, session.id, turnId).filter((message) => {
    const incomplete = isOnTheWay(message) || (failAccepted && message.delivery === 'accepted')
    return incomplete && message.messageId !== failed
  })
  return [
    ...expireRequests(read, session.id, turnId),
    ...lost.map((message) => deliveryChange(message, 'failed', 'turn_ended')),
    agentEvent('agent.turn_completed', {
      sessionId: session.id,
      turnId,
      itemId: newId(),
      seq: session.nextSeq,
      ...completion,
    }),
  ]
}
// Whether a break message was sent during the turn: after the message that opened it.
function brokeInto(read: ReadModel, turnId: string, message: UserMessageItem) {
  if (message.mode !== 'break') return false
  return messagesOfTurn(read, message.sessionId, turnId).some((other) => other.seq < message.seq)
}
function completeTurn(
  read: ReadModel,
  session: AgentSession,
  turnId: string,
  completion: Completion,
  newId: () => string,
): Decision {
  // A provider can finish its turn before acknowledging the stop. Never start another
  // turn in that gap, even if the next queued message was explicitly prioritized earlier.
  if (session.stopPending) {
    const interrupted: Completion = { ...completion, outcome: 'interrupted', error: null }
    return accept([...closeTurn(read, session, turnId, interrupted, newId), ...pause(session)])
  }
  const events = closeTurn(read, session, turnId, completion, newId)
  // After an error nothing is sent until a person resumes the queue: it would spend quota.
  if (completion.outcome === 'failed') return accept([...events, ...pause(session)])
  const next = nextQueued(read, session.id)
  // A break message goes out even while the queue is paused, and the queue stays paused.
  if (!next || (session.queue.paused && !brokeInto(read, turnId, next))) return accept(events)
  const turn = startQueuedTurn(next, newId())
  return accept([...events, turn.event], [turn.effect])
}

function failDelivery(
  read: ReadModel,
  session: AgentSession,
  message: UserMessageItem,
  reason: string,
  newId: () => string,
): Decision {
  const failed = deliveryChange(message, 'failed', reason)
  const turnId = session.activeTurnId
  // A steer goes into a turn that goes on without it. Any other message opens its turn, and a
  // turn the provider has not started never will without that message.
  const opensTurn = message.turnId === turnId && message.mode !== 'steer'
  if (!turnId || !opensTurn || session.activeTurnStartedAt) return accept([failed])
  const error = { code: 'delivery_failed', message: reason }
  const completion: Completion = {
    outcome: 'failed',
    durationMs: null,
    usage: null,
    totalCostUsd: null,
    error,
  }
  return accept([
    failed,
    ...closeTurn(read, session, turnId, completion, newId, message.messageId),
    agentEvent('agent.session_failed', { sessionId: session.id, ...error, retryable: true }),
    ...pause(session),
  ])
}

function unstall(session: AgentSession, turnId: string | null): NewEvent[] {
  if (!turnId || turnId !== session.activeTurnId || !session.stalled) return []
  return [agentEvent('agent.turn_unstalled', { sessionId: session.id, turnId })]
}

function ended(outcome: 'failed' | 'interrupted', error: Completion['error'] = null): Completion {
  return { outcome, error, durationMs: null, usage: null, totalCostUsd: null }
}

function decide(
  read: ReadModel,
  session: AgentSession,
  observation: Observation,
  newId: () => string,
): Decision {
  const sessionId = session.id
  switch (observation.type) {
    case 'ready': {
      const { providerSessionId, applied } = observation
      return accept([agentEvent('agent.session_ready', { sessionId, providerSessionId, applied })])
    }
    case 'config_applied': {
      // A key without a value reports nothing, and the journal would not keep it.
      const applied = Object.fromEntries(
        Object.entries(observation.applied).filter(([, value]) => value !== undefined),
      ) as typeof observation.applied
      if (!Object.keys(applied).length) return accept()
      return accept([agentEvent('agent.config_applied', { sessionId, applied })])
    }
    case 'delivered': {
      const message = messageOnTheWay(read, sessionId, observation.messageId)
      return accept(message?.delivery === 'sending' ? [deliveryChange(message, 'sent')] : [])
    }
    case 'accepted':
      return accept(
        [...new Set(observation.messageIds)].flatMap((messageId) => {
          const message = messageOnTheWay(read, sessionId, messageId)
          return message ? [deliveryChange(message, 'accepted')] : []
        }),
      )
    case 'delivery_failed': {
      const message = messageOnTheWay(read, sessionId, observation.messageId)
      if (!message) return accept()
      return failDelivery(read, session, message, observation.reason, newId)
    }
    case 'turn_started': {
      const { turnId } = observation
      // Recorded once, in any status: an interruption can be asked for before the turn starts.
      if (turnId !== session.activeTurnId || session.activeTurnStartedAt) return accept()
      const event = agentEvent('agent.turn_started', { sessionId, turnId })
      return accept([...unstall(session, turnId), event])
    }
    case 'item': {
      const { item } = observation
      if (read.get(AGENT_ITEMS_COLLECTION, item.id)) return accept()
      if (item.turnId !== null && item.turnId !== session.activeTurnId) return accept()
      const placed = { ...item, seq: session.nextSeq }
      return accept([
        ...unstall(session, item.turnId),
        agentEvent('agent.item_added', { sessionId, item: placed }),
      ])
    }
    case 'tool_completed': {
      const { itemId, status, output, truncated } = observation
      const row = read.get(AGENT_ITEMS_COLLECTION, itemId)
      const item = row && AgentItem.parse(row)
      if (item?.sessionId !== sessionId || item.kind !== 'tool_call' || item.status !== 'running')
        return accept()
      const data = { sessionId, itemId, status, output, truncated }
      return accept([...unstall(session, item.turnId), agentEvent('agent.tool_completed', data)])
    }
    case 'turn_completed': {
      const { turnId, outcome, durationMs, usage, totalCostUsd, error } = observation
      if (turnId !== session.activeTurnId) return accept()
      const completion = { outcome, durationMs, usage, totalCostUsd, error }
      return completeTurn(read, session, turnId, completion, newId)
    }
    case 'request_opened': {
      const { requestId, itemId, body, turnId } = observation
      if (
        turnId !== session.activeTurnId ||
        session.status === 'interrupting' ||
        findRequest(read, sessionId, requestId) ||
        read.get(AGENT_REQUESTS_COLLECTION, requestId) ||
        read.get(AGENT_ITEMS_COLLECTION, itemId)
      )
        return accept()
      if (
        (body.type === 'approval' && !session.capabilities.approvals) ||
        (body.type === 'question' && !session.capabilities.questions) ||
        (body.type === 'plan' && !session.capabilities.planMode)
      )
        return accept()
      return accept([
        ...unstall(session, turnId),
        agentEvent('agent.request_opened', {
          sessionId,
          requestId,
          itemId,
          turnId,
          seq: session.nextSeq,
          body,
        }),
      ])
    }
    case 'request_closed': {
      const { requestId, status, turnId } = observation
      if (turnId !== session.activeTurnId) return accept()
      const request = findRequest(read, sessionId, requestId)
      if (
        !request ||
        request.turnId !== turnId ||
        (request.status !== 'pending' && request.status !== 'answered')
      )
        return accept()
      return accept([
        ...unstall(session, request.turnId),
        agentEvent('agent.request_closed', { sessionId, requestId, status }),
      ])
    }
    case 'stalled': {
      const { turnId, phase, silentForMs } = observation
      if (turnId !== session.activeTurnId || session.status === 'interrupting') return accept()
      if (session.stalled?.phase === phase) return accept()
      return accept([agentEvent('agent.turn_stalled', { sessionId, turnId, phase, silentForMs })])
    }
    case 'unstalled':
      return accept(unstall(session, observation.turnId))
    case 'failed': {
      const { code, message, retryable, turnId } = observation
      if (turnId !== session.activeTurnId) return accept()
      const completion = ended('failed', { code, message })
      const close = closeTurn(read, session, turnId, completion, newId, undefined, true)
      const failure = agentEvent('agent.session_failed', { sessionId, code, message, retryable })
      return accept([...close, ...(session.stopPending ? [] : [failure]), ...pause(session)])
    }
    case 'stopped': {
      // Explicit stops outlive the active turn. Match the generated operation ID even
      // if a completion raced with the request and cleared the active turn.
      if (session.stopPending) {
        if (observation.stopId === undefined || observation.stopId !== session.stopId)
          return accept()
      } else if (
        observation.stopId !== undefined ||
        observation.turnId === null ||
        observation.turnId !== session.activeTurnId
      ) {
        return accept()
      }
      const turnId = session.activeTurnId
      return accept([
        ...(turnId ? closeTurn(read, session, turnId, ended('interrupted'), newId) : []),
        agentEvent('agent.session_stopped', { sessionId, reason: observation.reason }),
        ...pause(session),
      ])
    }
  }
}

export const observeCommands: Record<string, CommandSpec> = {
  [AGENT_COMMANDS.observe]: command(observePayload, (input, { read, actor, newId }) => {
    if (actor.kind === 'user')
      return {
        kind: 'reject',
        code: 'forbidden_actor',
        message: 'Only the server reports what a provider does',
      }
    const session = findSession(read, input.sessionId)
    // The server can report late about a session that was deleted.
    return session ? decide(read, session, input.observation, newId) : accept()
  }),
}
