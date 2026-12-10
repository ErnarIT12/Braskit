import {
  AGENT_ITEMS_COLLECTION,
  AGENT_REQUESTS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentEvents,
  AgentSession,
  type CollectionOp,
} from '@braskit/contracts'
import type { ReadModel, StoredEvent } from '../types.ts'

function upsertSession(session: AgentSession): CollectionOp {
  return {
    op: 'upsert',
    collection: AGENT_SESSIONS_COLLECTION,
    entity: AgentSession.parse(session),
  }
}
function removeAll(read: ReadModel, collection: string, sessionId: string): CollectionOp[] {
  return read
    .listWhere(collection, { sessionId })
    .map((row) => ({ op: 'remove', collection, id: row.id }))
}

// The time of every change is the time its event was recorded.
export function projectAgentEvent(row: StoredEvent, read: ReadModel): CollectionOp[] {
  const time = new Date(row.occurredAt).toISOString()
  function change(sessionId: string, apply: (session: AgentSession) => Partial<AgentSession>) {
    const session = AgentSession.parse(read.get(AGENT_SESSIONS_COLLECTION, sessionId))
    return upsertSession({
      ...session,
      ...apply(session),
      updatedAt: time,
      lastActivityAt: time,
    })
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
      return [change(sessionId, () => ({ title }))]
    }
    case 'agent.session_configured': {
      const { sessionId, requested } = AgentEvents[row.type].data.parse(row.data)
      return [change(sessionId, () => ({ requested }))]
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
