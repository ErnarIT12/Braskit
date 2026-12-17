import {
  AGENT_ITEMS_COLLECTION,
  AgentEvents,
  AgentItem,
  AgentSessionId,
  type AgentSessionStatus,
  MessageId,
  SendMode,
  TurnId,
} from '@braskit/contracts'
import { z } from 'zod'
import { command, type CommandSpec, type Decision, type ReadModel } from '../types.ts'
import {
  AGENT_COMMANDS,
  AGENT_EFFECTS,
  agentEffect,
  agentEvent,
  reject,
  withSession,
} from './sessions.ts'

export type UserMessageItem = Extract<AgentItem, { kind: 'user_message' }>
export type DeliverPayload = {
  sessionId: string
  messageId: string
  turnId: string
  delivery: 'turn' | 'steer'
}
export type InterruptPayload = { sessionId: string; turnId: string }

const sessionPayload = AgentEvents['agent.queue_resumed'].data
const messagePayload = z.strictObject({ sessionId: AgentSessionId, messageId: MessageId })
const sendPayload = messagePayload.extend({
  text: AgentEvents['agent.message_submitted'].data.shape.item.shape.text,
  mode: SendMode,
})

export function findMessage(read: ReadModel, messageId: string): UserMessageItem | null {
  const row = read.get(AGENT_ITEMS_COLLECTION, messageId)
  const item = row && AgentItem.parse(row)
  return item?.kind === 'user_message' ? item : null
}
// The message to deliver after the current turn: the lowest queue order goes first.
export function nextQueued(read: ReadModel, sessionId: string): UserMessageItem | null {
  const order = (item: UserMessageItem) => item.queueOrder ?? 0
  let next: UserMessageItem | null = null
  for (const row of read.listWhere(AGENT_ITEMS_COLLECTION, { sessionId, delivery: 'queued' })) {
    const item = AgentItem.parse(row)
    if (item.kind !== 'user_message') continue
    if (!next || order(item) < order(next)) next = item
  }
  return next
}
// No turn is running, so a message can go out now. An error does not keep the session busy.
function isFree(status: AgentSessionStatus) {
  return status === 'idle' || status === 'error'
}
function deliver(payload: DeliverPayload) {
  return agentEffect(AGENT_EFFECTS.deliver, payload)
}
// Takes a message out of the queue into a new turn.
export function startQueuedTurn(message: UserMessageItem, turnId: string) {
  const { sessionId, messageId } = message
  return {
    event: agentEvent('agent.message_delivery', {
      sessionId,
      messageId,
      delivery: 'sending',
      reason: null,
      turnId,
    }),
    effect: deliver({ sessionId, messageId, turnId, delivery: 'turn' }),
  }
}
function interruption(payload: InterruptPayload) {
  return {
    event: agentEvent('agent.interrupt_requested', payload),
    effect: agentEffect(AGENT_EFFECTS.interrupt, payload),
  }
}
const unsupported = (what: string) => reject('mode_unsupported', 'The provider cannot ' + what)

export const queueCommands: Record<string, CommandSpec> = {
  [AGENT_COMMANDS.send]: command(sendPayload, (input, { read, now, newId }) =>
    withSession(read, input.sessionId, (session) => {
      const { sessionId, messageId, text, mode } = input
      if (read.get(AGENT_ITEMS_COLLECTION, messageId))
        return reject('message_exists', 'The message was already sent')

      type Placement = Pick<
        UserMessageItem,
        'mode' | 'turnId' | 'delivery' | 'deliveryReason' | 'queueOrder'
      >
      const submit = (placed: Placement): Decision & { kind: 'accept' } => ({
        kind: 'accept',
        events: [
          agentEvent('agent.message_submitted', {
            sessionId,
            item: {
              id: messageId,
              messageId,
              sessionId,
              kind: 'user_message',
              text,
              seq: session.nextSeq,
              createdAt: new Date(now).toISOString(),
              parentToolCallItemId: null,
              ...placed,
            },
          }),
        ],
        result: { messageId, delivery: placed.delivery },
      })
      // Sends the message to the provider now, in the given turn.
      const send = (turnId: string, delivery: DeliverPayload['delivery']): Decision => ({
        ...submit({
          mode: delivery,
          turnId,
          delivery: 'sending',
          deliveryReason: null,
          queueOrder: null,
        }),
        effects: [deliver({ sessionId, messageId, turnId, delivery })],
      })
      const enqueue = (
        recorded: 'queue' | 'break',
        reason: string | null = null,
      ): Decision & { kind: 'accept' } =>
        submit({
          mode: recorded,
          turnId: null,
          delivery: 'queued',
          deliveryReason: reason,
          queueOrder:
            recorded === 'queue'
              ? session.nextSeq
              : (nextQueued(read, sessionId)?.queueOrder ?? 0) - 1,
        })

      if (isFree(session.status)) return send(newId(), 'turn')
      // A busy session takes only what its provider can do, also while a turn starts or stops.
      if (mode === 'steer' && !session.capabilities.steer) return unsupported('be steered')
      if (mode === 'break' && !session.capabilities.interrupt) return unsupported('be interrupted')
      if (session.status === 'starting' || session.status === 'interrupting') {
        if (mode === 'break') return enqueue('break')
        return enqueue('queue', mode === 'queue' ? null : 'session_busy')
      }
      // The provider is working on a turn.
      const turnId = session.activeTurnId!
      if (mode === 'steer') return send(turnId, 'steer')
      if (mode !== 'break') return enqueue('queue')
      const stop = interruption({ sessionId, turnId })
      const accepted = enqueue('break')
      return { ...accepted, events: [...accepted.events, stop.event], effects: [stop.effect] }
    }),
  ),
  [AGENT_COMMANDS.cancel]: command(messagePayload, (input, { read }) =>
    withSession(read, input.sessionId, () => {
      const message = findMessage(read, input.messageId)
      if (message?.sessionId !== input.sessionId || message.delivery !== 'queued')
        return reject('message_not_queued', 'The message is not waiting in the queue')
      return {
        kind: 'accept',
        events: [
          agentEvent('agent.message_delivery', { ...input, delivery: 'cancelled', reason: null }),
        ],
      }
    }),
  ),
  [AGENT_COMMANDS.interrupt]: command(sessionPayload, ({ sessionId }, { read }) =>
    withSession(read, sessionId, (session) => {
      const turnId = session.activeTurnId
      if (!turnId) return reject('not_running', 'No turn is running')
      if (!session.capabilities.interrupt) return unsupported('be interrupted')
      if (session.status === 'interrupting') return { kind: 'accept', events: [] }
      const stop = interruption({ sessionId, turnId })
      return { kind: 'accept', events: [stop.event], effects: [stop.effect] }
    }),
  ),
  [AGENT_COMMANDS.retry]: command(sessionPayload.extend({ turnId: TurnId }), (input, ctx) =>
    withSession(ctx.read, input.sessionId, (session) => {
      const { read, newId, now } = ctx
      const { sessionId, turnId } = input
      if (session.stopPending) return reject('session_busy', 'The session is stopping')
      const rows = read.listWhere(AGENT_ITEMS_COLLECTION, { sessionId, turnId })
      const items = rows.map((row) => AgentItem.parse(row)).sort((a, b) => a.seq - b.seq)
      const first = items.find((item) => item.kind === 'user_message' && item.mode !== 'steer')
      const end = items.find((item) => item.kind === 'turn_end')
      const stalled = session.activeTurnId === turnId && session.status === 'stalled'
      if (
        !first ||
        first.kind !== 'user_message' ||
        (!stalled && (!end || end.outcome === 'success'))
      )
        return reject('turn_not_retryable', 'This turn cannot be retried')
      if (session.activeTurnId && !stalled) return reject('session_busy', 'A turn is running')
      if (stalled && !session.capabilities.interrupt) return unsupported('be interrupted')

      const messageId = newId()
      const replacement = stalled ? null : newId()
      const event = agentEvent('agent.message_submitted', {
        sessionId,
        item: {
          id: messageId,
          messageId,
          sessionId,
          kind: 'user_message',
          text: first.text,
          retryOfTurnId: turnId,
          seq: session.nextSeq,
          createdAt: new Date(now).toISOString(),
          parentToolCallItemId: null,
          mode: replacement ? 'turn' : 'break',
          turnId: replacement,
          delivery: replacement ? 'sending' : 'queued',
          deliveryReason: null,
          queueOrder: replacement ? null : (nextQueued(read, sessionId)?.queueOrder ?? 0) - 1,
        },
      })
      if (replacement)
        return {
          kind: 'accept',
          events: [event],
          effects: [deliver({ sessionId, messageId, turnId: replacement, delivery: 'turn' })],
          result: { messageId },
        }
      // Keep the old turn active until the provider acknowledges its interruption.
      const stop = interruption({ sessionId, turnId })
      return {
        kind: 'accept',
        events: [event, stop.event],
        effects: [stop.effect],
        result: { messageId },
      }
    }),
  ),
  [AGENT_COMMANDS.resumeQueue]: command(sessionPayload, (input, { read, newId }) =>
    withSession(read, input.sessionId, (session) => {
      if (!session.queue.paused) return reject('queue_not_paused', 'The queue is not paused')
      const resumed = agentEvent('agent.queue_resumed', input)
      // A running turn takes the next message when it ends.
      const next = isFree(session.status) ? nextQueued(read, input.sessionId) : null
      if (!next) return { kind: 'accept', events: [resumed] }
      const turn = startQueuedTurn(next, newId())
      return { kind: 'accept', events: [resumed, turn.event], effects: [turn.effect] }
    }),
  ),
}
