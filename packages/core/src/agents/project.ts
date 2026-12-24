import {
  AGENT_ITEMS_COLLECTION,
  AGENT_REQUESTS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentEvents,
  AgentItem,
  AgentRequest,
  AgentSession,
  AppliedConfig,
  type CollectionOp,
} from '@braskit/contracts'
import type { ReadModel, StoredEvent } from '../types.ts'
import { findMessage } from './queue.ts'
import { findRequest } from './requests.ts'

// What is known about a provider that has reported nothing yet.
const nothingApplied: AppliedConfig = {
  model: null,
  effort: null,
  permissionMode: null,
  authSource: 'unknown',
  agentVersion: null,
}

function upsertSession(session: AgentSession): CollectionOp {
  return {
    op: 'upsert',
    collection: AGENT_SESSIONS_COLLECTION,
    entity: AgentSession.parse(session),
  }
}
function upsertItem(item: AgentItem): CollectionOp {
  return { op: 'upsert', collection: AGENT_ITEMS_COLLECTION, entity: AgentItem.parse(item) }
}
// The first 120 characters of a message on one line.
function previewOf(text: string): string | null {
  const start = text.replace(/\s+/g, ' ').trim().slice(0, 120)
  // A cut between the halves of a surrogate pair would leave half a character.
  return start.replace(/[\ud800-\udbff]$/, '').trimEnd() || null
}
// A message that gets a turn the session does not have yet starts that turn.
function starting(turnId: string) {
  return {
    status: 'starting',
    activeTurnId: turnId,
    activeTurnStartedAt: null,
    stalled: null,
    lastError: null,
  } as const
}
function removeAll(read: ReadModel, collection: string, sessionId: string): CollectionOp[] {
  return read
    .listWhere(collection, { sessionId })
    .map((row) => ({ op: 'remove', collection, id: row.id }))
}

function activity(session: AgentSession): AgentSession['status'] {
  if (session.status === 'interrupting') return 'interrupting'
  if (session.pendingRequests > 0) return 'awaiting_human'
  if (session.stalled) return 'stalled'
  if (session.activeTurnId) return session.activeTurnStartedAt === null ? 'starting' : 'running'
  return session.status === 'error' ? 'error' : 'idle'
}

// The time of every change is the time its event was recorded.
export function projectAgentEvent(row: StoredEvent, read: ReadModel): CollectionOp[] {
  const time = new Date(row.occurredAt).toISOString()
  function change(sessionId: string, apply: (session: AgentSession) => Partial<AgentSession>) {
    const session = AgentSession.parse(read.get(AGENT_SESSIONS_COLLECTION, sessionId))
    const changed = { ...session, ...apply(session), updatedAt: time, lastActivityAt: time }
    // A pause holds messages back, so it ends with the last of them.
    if (!changed.queue.count) changed.queue = { count: 0, paused: false }
    return upsertSession(changed)
  }
  switch (row.type) {
    case 'agent.session_created': {
      const { sessionId, ...fields } = AgentEvents[row.type].data.parse(row.data)
      return [
        upsertSession({
          ...fields,
          id: sessionId,
          preview: null,
          accountId: null,
          applied: null,
          providerSessionId: null,
          status: 'idle',
          activeTurnId: null,
          activeTurnStartedAt: null,
          stalled: null,
          queue: { count: 0, paused: false },
          pendingRequests: 0,
          nextSeq: 0,
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: null,
            turns: 0,
          },
          lastError: null,
          createdAt: time,
          updatedAt: time,
          lastActivityAt: time,
        }),
      ]
    }
    case 'agent.session_renamed': {
      const { sessionId, title } = AgentEvents[row.type].data.parse(row.data)
      return [change(sessionId, () => ({ title, titleRevision: row.position }))]
    }
    case 'agent.session_configured': {
      const { sessionId, requested } = AgentEvents[row.type].data.parse(row.data)
      return [change(sessionId, () => ({ requested }))]
    }
    case 'agent.message_submitted': {
      const { sessionId, item } = AgentEvents[row.type].data.parse(row.data)
      return [
        upsertItem({ ...item, createdAt: time }),
        change(sessionId, ({ queue, nextSeq, preview, title, activeTurnId }) => ({
          nextSeq: Math.max(nextSeq, item.seq + 1),
          queue: item.delivery === 'queued' ? { ...queue, count: queue.count + 1 } : queue,
          preview: preview ?? (title === null ? previewOf(item.text) : null),
          ...(item.turnId && item.turnId !== activeTurnId ? starting(item.turnId) : {}),
        })),
      ]
    }
    case 'agent.message_delivery': {
      const data = AgentEvents[row.type].data.parse(row.data)
      const { sessionId, messageId, delivery, reason, turnId } = data
      const message = findMessage(read, messageId)!
      // A message never goes back to the queue, so leaving `queued` shortens it.
      const left = message.delivery === 'queued' ? 1 : 0
      return [
        upsertItem({
          ...message,
          delivery,
          deliveryReason: reason,
          turnId: turnId ?? message.turnId,
        }),
        change(sessionId, ({ queue }) => ({
          queue: { ...queue, count: queue.count - left },
          ...(turnId ? starting(turnId) : {}),
        })),
      ]
    }
    case 'agent.session_ready': {
      const { sessionId, providerSessionId, applied } = AgentEvents[row.type].data.parse(row.data)
      return [change(sessionId, () => ({ providerSessionId, applied }))]
    }
    case 'agent.config_applied': {
      const data = AgentEvents[row.type].data.parse(row.data)
      return [
        change(data.sessionId, ({ applied }) => ({
          applied: AppliedConfig.parse({
            ...(applied ?? nothingApplied),
            ...data.applied,
          }),
        })),
      ]
    }
    case 'agent.session_failed': {
      const { sessionId, ...lastError } = AgentEvents[row.type].data.parse(row.data)
      return [
        change(sessionId, () => ({
          status: 'error',
          lastError,
          stopPending: undefined,
          stopId: undefined,
        })),
      ]
    }
    case 'agent.stop_requested': {
      const { sessionId, stopId } = AgentEvents[row.type].data.parse(row.data)
      // Older journals may contain uncorrelated stop requests. They cannot be resumed.
      if (stopId === undefined) return []
      return [change(sessionId, () => ({ status: 'interrupting', stopPending: true, stopId }))]
    }
    case 'agent.session_stopped': {
      const { sessionId } = AgentEvents[row.type].data.parse(row.data)
      return [
        change(sessionId, () => ({
          status: 'idle',
          stalled: null,
          providerSessionId: null,
          activeTurnId: null,
          activeTurnStartedAt: null,
          lastError: null,
          stopPending: undefined,
          stopId: undefined,
        })),
      ]
    }
    case 'agent.turn_stalled': {
      const { sessionId, phase } = AgentEvents[row.type].data.parse(row.data)
      return [
        change(sessionId, (session) => {
          const stalled = { phase, since: time }
          return { stalled, status: activity({ ...session, stalled }) }
        }),
      ]
    }
    case 'agent.turn_unstalled': {
      const { sessionId } = AgentEvents[row.type].data.parse(row.data)
      return [
        change(sessionId, (session) => ({
          stalled: null,
          status: activity({ ...session, stalled: null }),
        })),
      ]
    }
    case 'agent.request_opened': {
      const data = AgentEvents[row.type].data.parse(row.data)
      const { sessionId, requestId, itemId, seq, turnId, body } = data
      const session = AgentSession.parse(read.get(AGENT_SESSIONS_COLLECTION, sessionId))
      const summary =
        body.type === 'approval'
          ? (body.title ?? body.toolName)
          : body.type === 'question'
            ? (body.questions[0]?.header ?? 'Question')
            : 'Plan'
      return [
        upsertItem({
          id: itemId,
          sessionId,
          turnId,
          seq,
          createdAt: time,
          parentToolCallItemId: body.type === 'approval' ? body.toolCallItemId : null,
          kind: 'request',
          requestId,
          body,
          status: 'pending',
          response: null,
        }),
        {
          op: 'upsert',
          collection: AGENT_REQUESTS_COLLECTION,
          entity: AgentRequest.parse({
            id: requestId,
            sessionId,
            projectId: session.projectId,
            itemId,
            type: body.type,
            summary,
            openedAt: time,
          }),
        },
        change(sessionId, (agent) => {
          const pendingRequests = agent.pendingRequests + 1
          return {
            pendingRequests,
            nextSeq: Math.max(agent.nextSeq, seq + 1),
            status: activity({ ...agent, pendingRequests }),
          }
        }),
      ]
    }
    case 'agent.request_answered':
    case 'agent.request_closed': {
      const data = AgentEvents[row.type].data.parse(row.data)
      const { sessionId, requestId } = data
      const item = findRequest(read, sessionId, requestId)
      if (!item) return []
      const removal: CollectionOp = {
        op: 'remove',
        collection: AGENT_REQUESTS_COLLECTION,
        id: requestId,
      }
      return [
        upsertItem(
          'response' in data
            ? { ...item, status: 'answered', response: data.response }
            : { ...item, status: data.status },
        ),
        ...(item.status === 'pending' ? [removal] : []),
        change(sessionId, (session) => {
          const pendingRequests = session.pendingRequests - (item.status === 'pending' ? 1 : 0)
          return { pendingRequests, status: activity({ ...session, pendingRequests }) }
        }),
      ]
    }
    case 'agent.turn_started': {
      const { sessionId, turnId } = AgentEvents[row.type].data.parse(row.data)
      return [
        change(sessionId, ({ status, activeTurnId }) => {
          if (turnId !== activeTurnId) return {}
          // Only a starting turn becomes a running one: an interruption stays in progress.
          const running = status === 'starting' ? 'running' : status
          return { status: running, activeTurnStartedAt: time }
        }),
      ]
    }
    case 'agent.turn_completed': {
      const data = AgentEvents[row.type].data.parse(row.data)
      const { sessionId, turnId, seq, usage, totalCostUsd } = data
      return [
        upsertItem({
          id: data.itemId,
          sessionId,
          turnId,
          seq,
          createdAt: time,
          parentToolCallItemId: null,
          kind: 'turn_end',
          outcome: data.outcome,
          durationMs: data.durationMs,
          usage,
          costUsd: totalCostUsd,
          error: data.error,
        }),
        change(sessionId, ({ nextSeq, usage: sum, stopPending }) => ({
          status: stopPending ? 'interrupting' : 'idle',
          activeTurnId: null,
          activeTurnStartedAt: null,
          stalled: null,
          nextSeq: Math.max(nextSeq, seq + 1),
          usage: {
            inputTokens: sum.inputTokens + (usage?.inputTokens ?? 0),
            outputTokens: sum.outputTokens + (usage?.outputTokens ?? 0),
            cacheReadTokens: sum.cacheReadTokens + (usage?.cacheReadTokens ?? 0),
            cacheWriteTokens: sum.cacheWriteTokens + (usage?.cacheWriteTokens ?? 0),
            // The provider reports the cost of the whole session, not of the turn.
            costUsd: totalCostUsd ?? sum.costUsd,
            turns: sum.turns + 1,
          },
        })),
      ]
    }
    case 'agent.item_added': {
      const { sessionId, item } = AgentEvents[row.type].data.parse(row.data)
      return [
        upsertItem({ ...item, createdAt: time }),
        change(sessionId, ({ nextSeq }) => ({ nextSeq: Math.max(nextSeq, item.seq + 1) })),
      ]
    }
    case 'agent.tool_completed': {
      const data = AgentEvents[row.type].data.parse(row.data)
      const { sessionId, status, output, truncated } = data
      const item = AgentItem.parse(read.get(AGENT_ITEMS_COLLECTION, data.itemId))
      return [
        upsertItem({ ...item, status, output, truncated, completedAt: time } as AgentItem),
        change(sessionId, () => ({})),
      ]
    }
    case 'agent.queue_paused': {
      const { sessionId } = AgentEvents[row.type].data.parse(row.data)
      return [change(sessionId, ({ queue }) => ({ queue: { ...queue, paused: true } }))]
    }
    case 'agent.queue_resumed': {
      const { sessionId } = AgentEvents[row.type].data.parse(row.data)
      return [change(sessionId, ({ queue }) => ({ queue: { ...queue, paused: false } }))]
    }
    case 'agent.interrupt_requested': {
      const { sessionId } = AgentEvents[row.type].data.parse(row.data)
      return [change(sessionId, () => ({ status: 'interrupting' }))]
    }
    case 'agent.session_deleted': {
      const { sessionId } = AgentEvents[row.type].data.parse(row.data)
      return [
        { op: 'remove', collection: AGENT_SESSIONS_COLLECTION, id: sessionId },
        ...removeAll(read, AGENT_ITEMS_COLLECTION, sessionId),
        ...removeAll(read, AGENT_REQUESTS_COLLECTION, sessionId),
      ]
    }
    default:
      return []
  }
}
