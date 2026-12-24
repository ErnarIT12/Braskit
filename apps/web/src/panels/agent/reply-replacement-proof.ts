import type { AgentItem, AgentSession } from '@braskit/contracts'
import type { ConnectionState } from '@braskit/client-core'
import { reviewComparisonFits } from './compare-review.ts'

export type ReplyProof = {
  connection: ConnectionState
  sessionId: string
  rows: readonly AgentItem[]
}

/** Only the latest complete, retained, tool-free successful turn is an eligible source. */
export function latestReplacementReply(rows: readonly AgentItem[], session: AgentSession) {
  if (
    session.provider !== 'openai-review' ||
    session.requested.permissionMode !== 'read-only' ||
    session.requested.model !== null ||
    session.requested.effort !== null ||
    session.status !== 'idle' ||
    session.activeTurnId !== null ||
    session.stopPending ||
    session.pendingRequests !== 0 ||
    session.queue.count !== 0 ||
    session.lastError !== null ||
    !validReplyRows(rows, session.id) ||
    rows.some((row, index) => index > 0 && row.seq <= rows[index - 1]!.seq)
  )
    return null
  const last = rows.at(-1)
  if (
    last?.kind !== 'turn_end' ||
    last.outcome !== 'success' ||
    last.error !== null ||
    last.turnId === null ||
    last.parentToolCallItemId !== null ||
    last.seq !== session.nextSeq - 1
  )
    return null
  const turn = rows.filter((row) => row.turnId === last.turnId)
  if (turn.length !== 3) return null
  const [user, reply, end] = turn
  if (
    user?.kind !== 'user_message' ||
    user.delivery !== 'accepted' ||
    user.mode !== 'turn' ||
    user.parentToolCallItemId !== null ||
    reply?.kind !== 'assistant_text' ||
    reply.parentToolCallItemId !== null ||
    end !== last ||
    user.seq + 1 !== reply.seq ||
    reply.seq + 1 !== last.seq ||
    !reviewComparisonFits(reply.text) ||
    !reply.text.isWellFormed() ||
    reply.text.includes('\0')
  )
    return null
  return reply
}

export function validReplyRows(rows: readonly AgentItem[], sessionId: string): boolean {
  if (rows.length > 100) return false
  const ids = new Set<string>()
  const seqs = new Set<number>()
  for (const row of rows) {
    if (
      row.sessionId !== sessionId ||
      ids.has(row.id) ||
      seqs.has(row.seq) ||
      !Number.isSafeInteger(row.seq) ||
      row.seq < 0
    )
      return false
    ids.add(row.id)
    seqs.add(row.seq)
  }
  return true
}

/** Current transcript authority is separate from the display cache, and retires synchronously. */
export function createReplyProof() {
  let current: ReplyProof | null = null
  const listeners = new Set<() => void>()
  function publish(value: ReplyProof | null) {
    current = value
    // A callback may unsubscribe or install another listener; notify only this snapshot.
    const snapshot = Array.from(listeners)
    for (const listener of snapshot) listener()
  }
  return {
    get: () => current,
    publish,
    clear: () => publish(null),
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
