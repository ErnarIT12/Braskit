import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentSession,
  ItemId,
  MAX_REVIEW_USAGE_LEASE_MS,
  MAX_REVIEW_USAGE_RETAINED_SESSIONS,
  MessageId,
  PROJECTS_COLLECTION,
  Project,
  type Clock,
  type Timers,
} from '@braskit/contracts'
import type { CommitBatch, ReadModel } from '@braskit/core'
import { readReviewTokenReport, type ReviewTokenReport } from './review-token-report.ts'

export const REVIEW_USAGE_LIMITS = {
  pendingCount: 16,
  pendingMs: 10_000,
  retainedCount: MAX_REVIEW_USAGE_RETAINED_SESSIONS,
  retainedMs: MAX_REVIEW_USAGE_LEASE_MS,
} as const

type MeasuredReview = Extract<ReviewTokenReport, { kind: 'reported' }>
type Scope = { projectId: string; sessionId: string; turnId: string }
type Expiry = { at: number; handle: unknown }
type Attempt = Scope & { itemId: string; messageId: string; effectId: number }
type Pending = Attempt & { report: MeasuredReview; expires: number }
type Retained = Scope & {
  itemId: string
  terminalId: string
  seq: number
  report: MeasuredReview
  expires: number
}

export function measuredReviewReport(
  report: ReviewTokenReport | undefined,
): MeasuredReview | undefined {
  if (report?.kind !== 'reported') return
  const checked = readReviewTokenReport({
    usage: { input_tokens: report.inputTokens, output_tokens: report.outputTokens },
  })
  return checked.kind === 'reported' ? checked : undefined
}

function fields(data: unknown): Record<string, unknown> | undefined {
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : undefined
}

function itemMatches(row: unknown, owner: Scope, id: string, kind: string, seq: number): boolean {
  const item = fields(row)
  return (
    item?.id === id &&
    item.sessionId === owner.sessionId &&
    item.turnId === owner.turnId &&
    item.kind === kind &&
    item.seq === seq &&
    (kind !== 'turn_end' || item.outcome === 'success')
  )
}

function successProof(
  batch: CommitBatch,
  pending: Pending,
): Pick<Retained, 'terminalId' | 'seq'> | undefined {
  const prefix = `effect:${pending.effectId}:`
  const stream = 'agent:' + pending.sessionId
  const accepted = batch.events.find(
    (event) =>
      event.commandId === prefix + '0' &&
      event.stream === stream &&
      event.type === 'agent.message_delivery',
  )
  const assistant = batch.events.find(
    (event) =>
      event.commandId === prefix + '1' &&
      event.stream === stream &&
      event.type === 'agent.item_added',
  )
  const terminal = batch.events.find(
    (event) =>
      event.commandId === prefix + '2' &&
      event.stream === stream &&
      event.type === 'agent.turn_completed',
  )
  if (
    !accepted ||
    !assistant ||
    !terminal ||
    accepted.position >= assistant.position ||
    assistant.position >= terminal.position
  )
    return
  const message = fields(accepted.data)
  const answer = fields(assistant.data)
  const end = fields(terminal.data)
  if (
    message?.sessionId !== pending.sessionId ||
    message.messageId !== pending.messageId ||
    message.delivery !== 'accepted' ||
    answer?.sessionId !== pending.sessionId ||
    end?.sessionId !== pending.sessionId ||
    end.turnId !== pending.turnId ||
    end.outcome !== 'success' ||
    typeof end.itemId !== 'string' ||
    !ItemId.safeParse(end.itemId).success ||
    typeof end.seq !== 'number' ||
    !Number.isSafeInteger(end.seq) ||
    end.seq < 1 ||
    !itemMatches(answer.item, pending, pending.itemId, 'assistant_text', end.seq - 1)
  )
    return
  const { itemId: terminalId, seq } = end
  const upserted = (id: string, kind: string, sequence: number) =>
    batch.ops.some(
      (op) =>
        op.collection === AGENT_ITEMS_COLLECTION &&
        op.op === 'upsert' &&
        itemMatches(op.entity, pending, id, kind, sequence),
    )
  if (
    !upserted(pending.itemId, 'assistant_text', seq - 1) ||
    !upserted(terminalId, 'turn_end', seq)
  )
    return
  return { terminalId, seq }
}

/** Measured data only, for the process lifetime. No snapshots, journal changes or publication. */
export function createReviewUsage(deps: {
  storage: Pick<ReadModel, 'get'>
  clock: Clock
  timers: Timers
  /** False inside any outer storage transaction, even if a nested Core callback ran. */
  isCommitted(): boolean
}) {
  const { storage, clock, timers, isCommitted } = deps
  const pending = new Map<string, Pending>()
  const retained = new Map<string, Retained>()
  let closed = false
  let lastClock = -Infinity
  let timer: Expiry | undefined

  function stopTimer(): void {
    const previous = timer
    timer = undefined
    if (previous) timers.clearTimeout(previous.handle)
  }
  function discardAll(): void {
    pending.clear()
    retained.clear()
    try {
      stopTimer()
    } catch {
      // Timers and measurement cannot affect delivery or its diagnostics.
    }
  }
  function advance(): number {
    const now = clock.now()
    if (!Number.isFinite(now)) throw new Error('Invalid review usage clock')
    if (now < lastClock) discardAll()
    lastClock = now
    for (const [id, value] of pending) if (value.expires <= now) pending.delete(id)
    for (const [id, value] of retained) if (value.expires <= now) retained.delete(id)
    return now
  }
  function schedule(now: number): void {
    let next = Infinity
    for (const value of pending.values()) next = Math.min(next, value.expires)
    for (const value of retained.values()) next = Math.min(next, value.expires)
    if (timer?.at === next) return
    stopTimer()
    if (next === Infinity) return
    const lease: Expiry = { at: next, handle: undefined }
    timer = lease
    lease.handle = timers.setTimeout(
      () => {
        if (closed || timer !== lease) return
        timer = undefined
        guarded(() => {}, false)
      },
      Math.max(0, next - now),
    )
  }

  function guarded<T>(use: (now: number) => T, requireCommit = true): T | undefined {
    if (closed) return
    try {
      const now = advance()
      const result = !requireCommit || isCommitted() ? use(now) : undefined
      schedule(now)
      return result
    } catch {
      // A failed read, clock or timer is indistinguishable from an unavailable measurement.
      discardAll()
    }
  }

  function sessionFor(owner: Scope) {
    const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, owner.projectId))
    if (
      !project.success ||
      project.data.id !== owner.projectId ||
      project.data.inspection.status !== 'ok'
    )
      return
    const session = AgentSession.safeParse(storage.get(AGENT_SESSIONS_COLLECTION, owner.sessionId))
    if (
      !session.success ||
      session.data.id !== owner.sessionId ||
      session.data.projectId !== owner.projectId ||
      session.data.provider !== 'openai-review' ||
      session.data.requested.permissionMode !== 'read-only' ||
      session.data.stopPending
    )
      return
    return session.data
  }

  function activeFor(owner: Scope): boolean {
    const session = sessionFor(owner)
    return session?.status === 'running' && session.activeTurnId === owner.turnId
  }

  function retainedFor(value: Retained): boolean {
    const session = sessionFor(value)
    // A success that starts another turn immediately is intentionally not retained by this view.
    return (
      session?.status === 'idle' &&
      session.activeTurnId === null &&
      session.nextSeq === value.seq + 1 &&
      itemMatches(
        storage.get(AGENT_ITEMS_COLLECTION, value.itemId),
        value,
        value.itemId,
        'assistant_text',
        value.seq - 1,
      ) &&
      itemMatches(
        storage.get(AGENT_ITEMS_COLLECTION, value.terminalId),
        value,
        value.terminalId,
        'turn_end',
        value.seq,
      )
    )
  }

  function blocked(batch: CommitBatch, owner: Scope): boolean {
    return (
      batch.ops.some(
        (op) =>
          op.op === 'remove' &&
          ((op.collection === PROJECTS_COLLECTION && op.id === owner.projectId) ||
            (op.collection === AGENT_SESSIONS_COLLECTION && op.id === owner.sessionId)),
      ) ||
      batch.events.some(
        (event) =>
          event.stream === 'agent:' + owner.sessionId &&
          (event.type === 'agent.stop_requested' ||
            event.type === 'agent.session_stopped' ||
            event.type === 'agent.interrupt_requested'),
      )
    )
  }

  function touched(batch: CommitBatch, owner: Scope, ...items: string[]): boolean {
    return batch.ops.some((op) => {
      const id = op.op === 'upsert' ? op.entity.id : op.id
      return (
        (op.collection === PROJECTS_COLLECTION && id === owner.projectId) ||
        (op.collection === AGENT_SESSIONS_COLLECTION && id === owner.sessionId) ||
        (op.collection === AGENT_ITEMS_COLLECTION && items.includes(id))
      )
    })
  }

  function fit<T>(map: Map<string, T>, maximum: number): void {
    if (map.size < maximum) return
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }

  function read(owner: Scope): { report: MeasuredReview; validForMs: number } | undefined {
    return guarded((now) => {
      const result = retained.get(owner.sessionId)
      if (!result || result.projectId !== owner.projectId || result.turnId !== owner.turnId) return
      if (!retainedFor(result)) {
        retained.delete(owner.sessionId)
        return
      }
      const validForMs = Math.floor(result.expires - now)
      if (validForMs < 1) return
      return { report: { ...result.report }, validForMs }
    })
  }

  function readProject(projectId: string) {
    return guarded((now) => {
      let contributingSessions = 0
      let inputTokens = 0
      let outputTokens = 0
      let validForMs: number = REVIEW_USAGE_LIMITS.retainedMs
      // Retained is keyed by session ID: at most one latest proven successful turn per session.
      for (const [id, value] of retained) {
        if (value.projectId !== projectId) continue
        const remaining = Math.floor(value.expires - now)
        if (id !== value.sessionId || remaining < 1 || !retainedFor(value)) {
          retained.delete(id)
          continue
        }
        contributingSessions++
        inputTokens += value.report.inputTokens
        outputTokens += value.report.outputTokens
        validForMs = Math.min(validForMs, remaining)
      }
      if (!contributingSessions) return
      return { contributingSessions, inputTokens, outputTokens, validForMs }
    })
  }

  return {
    read,
    readProject,
    stage(attempt: Attempt, candidate: ReviewTokenReport): void {
      guarded((now) => {
        const report = measuredReviewReport(candidate)
        if (
          !report ||
          !Number.isSafeInteger(attempt.effectId) ||
          attempt.effectId < 1 ||
          !ItemId.safeParse(attempt.itemId).success ||
          !MessageId.safeParse(attempt.messageId).success ||
          pending.has(attempt.sessionId) ||
          !activeFor(attempt) ||
          storage.get(AGENT_ITEMS_COLLECTION, attempt.itemId)
        )
          return
        const message = storage.get(AGENT_ITEMS_COLLECTION, attempt.messageId)
        if (
          message?.id !== attempt.messageId ||
          message.kind !== 'user_message' ||
          message.sessionId !== attempt.sessionId ||
          message.turnId !== attempt.turnId ||
          message.delivery !== 'sending'
        )
          return
        fit(pending, REVIEW_USAGE_LIMITS.pendingCount)
        const { projectId, sessionId, turnId, itemId, messageId, effectId } = attempt
        pending.set(sessionId, {
          projectId,
          sessionId,
          turnId,
          itemId,
          messageId,
          effectId,
          report,
          expires: now + REVIEW_USAGE_LIMITS.pendingMs,
        })
      })
    },
    committed(batch: CommitBatch): void {
      guarded((now) => {
        if (!isCommitted()) {
          // Core may notify while an outer SQLite transaction is still open. We
          // can neither promote from it nor know if its deletions will commit.
          discardAll()
          return
        }
        for (const [id, value] of retained) {
          if (
            blocked(batch, value) ||
            (touched(batch, value, value.itemId, value.terminalId) && !retainedFor(value))
          )
            retained.delete(id)
        }
        for (const [id, value] of pending) {
          if (blocked(batch, value)) {
            pending.delete(id)
            continue
          }
          if (
            batch.events.some(({ commandId }) => commandId.startsWith(`effect:${value.effectId}:`))
          ) {
            pending.delete(id)
            const proof = successProof(batch, value)
            if (!proof) continue
            const result: Retained = {
              projectId: value.projectId,
              sessionId: id,
              turnId: value.turnId,
              itemId: value.itemId,
              report: value.report,
              expires: now + REVIEW_USAGE_LIMITS.retainedMs,
              ...proof,
            }
            if (!retainedFor(result)) continue
            retained.delete(id)
            fit(retained, REVIEW_USAGE_LIMITS.retainedCount)
            retained.set(id, result)
          } else if (touched(batch, value, value.messageId, value.itemId) && !activeFor(value)) {
            pending.delete(id)
          }
        }
      }, false)
    },
    cancel(sessionId: string, turnId: string): void {
      guarded(() => {
        if (pending.get(sessionId)?.turnId === turnId) pending.delete(sessionId)
        if (retained.get(sessionId)?.turnId === turnId) retained.delete(sessionId)
      }, false)
    },
    get(owner: Scope): MeasuredReview | undefined {
      return read(owner)?.report
    },
    close(): void {
      closed = true
      discardAll()
    },
  }
}
export type ReviewUsage = ReturnType<typeof createReviewUsage>
