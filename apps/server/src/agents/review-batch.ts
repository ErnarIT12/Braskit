import {
  AGENT_ITEMS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentItem,
  AgentSession,
  PROJECTS_COLLECTION,
  Project,
  getReviewBatch,
  getReviewBatchSupport,
  ReviewBatchReceipt,
  startReviewBatch,
  type ReviewBatchLink,
  type ReviewBatchPhase,
  type ReviewBatchSnapshot,
  type ReviewBatchSupport,
} from '@braskit/contracts'
import {
  MAX_REVIEW_BATCH_RECEIPTS,
  REVIEW_BATCH_COMMAND,
  type CoreStorage,
  type EventCore,
} from '@braskit/core'
import { RpcFailure, method, type MethodHandler } from '@braskit/rpc'
import type { AgentProvider } from './provider.ts'

type FoundBatch = Extract<ReviewBatchSnapshot, { kind: 'found' }>
type Run = Pick<ReviewBatchReceipt, 'projectId' | 'runId'>
type Admission = ({ kind: 'reserved' } & Run) | { kind: 'active'; receipt: ReviewBatchReceipt }

// Only locally constructed refusals are safe to let cross the RPC boundary.
class BatchRefusal extends RpcFailure {}
const refused = (message: string) => new BatchRefusal('rejected', message)
const unavailable = () => new BatchRefusal('unavailable', 'Review batch status is unavailable')
const terminal = (phase: ReviewBatchPhase) =>
  phase === 'completed' || phase === 'failed' || phase === 'interrupted'

type VerifiedChild = {
  session: AgentSession
  message: Extract<AgentItem, { kind: 'user_message' }>
}

function scopedFirstTurn(
  storage: CoreStorage,
  projectId: string,
  link: ReviewBatchReceipt['children'][number],
): VerifiedChild | null {
  const { sessionId, messageId, turnId } = link
  const session = AgentSession.safeParse(storage.get(AGENT_SESSIONS_COLLECTION, sessionId))
  if (
    !session.success ||
    session.data.id !== sessionId ||
    session.data.projectId !== projectId ||
    session.data.provider !== 'openai-review'
  )
    return null

  // A receipt may have a valid session but a foreign message identifier. Filter by the
  // verified session and original-turn identity before fetching any transcript JSON.
  const rows = storage.listWhere(
    AGENT_ITEMS_COLLECTION,
    { sessionId, turnId, id: messageId, kind: 'user_message', seq: 0 },
    { orderBy: 'seq', direction: 'asc', limit: 2 },
  )
  if (rows.length !== 1) return null
  const message = AgentItem.safeParse(rows[0])
  if (
    !message.success ||
    message.data.kind !== 'user_message' ||
    message.data.id !== messageId ||
    message.data.sessionId !== sessionId ||
    message.data.turnId !== turnId ||
    message.data.seq !== 0 ||
    message.data.mode !== 'turn' ||
    message.data.retryOfTurnId !== undefined
  )
    return null
  return { session: session.data, message: message.data }
}

function phase(
  storage: CoreStorage,
  link: ReviewBatchReceipt['children'][number],
  child: VerifiedChild | null,
): ReviewBatchPhase {
  if (!child) return 'unavailable'
  const { sessionId, turnId } = link
  const ends = storage.listWhere(
    AGENT_ITEMS_COLLECTION,
    { sessionId, turnId, kind: 'turn_end' },
    { orderBy: 'seq', direction: 'desc', limit: 2 },
  )
  const end = AgentItem.safeParse(ends[0])
  if (
    ends.length === 1 &&
    end.success &&
    end.data.kind === 'turn_end' &&
    end.data.sessionId === sessionId &&
    end.data.turnId === turnId &&
    end.data.seq > child.message.seq
  ) {
    return end.data.outcome === 'success' ? 'completed' : end.data.outcome
  }
  if (ends.length !== 0 || child.session.activeTurnId !== turnId) return 'unavailable'
  const { status, activeTurnStartedAt } = child.session
  if (status === 'starting' && activeTurnStartedAt === null) return 'queued'
  if (status === 'running' && activeTurnStartedAt !== null) return 'running'
  return 'unavailable'
}

function publicLink({ projectId, runId, children }: ReviewBatchReceipt): ReviewBatchLink {
  return {
    projectId,
    runId,
    sessionIds: [children[0].sessionId, children[1].sessionId],
  }
}

function validReceipt(raw: unknown, { projectId, runId }: Run): ReviewBatchReceipt | null {
  const parsed = ReviewBatchReceipt.safeParse(raw)
  return parsed.success && parsed.data.projectId === projectId && parsed.data.runId === runId
    ? parsed.data
    : null
}

function readChildren(storage: CoreStorage, receipt: ReviewBatchReceipt) {
  return [
    scopedFirstTurn(storage, receipt.projectId, receipt.children[0]),
    scopedFirstTurn(storage, receipt.projectId, receipt.children[1]),
  ] as const
}

function snapshotFromChildren(
  storage: CoreStorage,
  receipt: ReviewBatchReceipt,
  children: readonly [VerifiedChild | null, VerifiedChild | null],
): FoundBatch {
  return {
    kind: 'found',
    receipt: publicLink(receipt),
    phases: [
      phase(storage, receipt.children[0], children[0]),
      phase(storage, receipt.children[1], children[1]),
    ],
  }
}

// The internal admission path retains its original unavailable-phase semantics.
export function readReviewBatchSnapshot(
  storage: CoreStorage,
  receipt: ReviewBatchReceipt,
): FoundBatch {
  return snapshotFromChildren(storage, receipt, readChildren(storage, receipt))
}

// Public reads must not reveal IDs from a missing, foreign, or otherwise unverifiable child.
// This helper is read-only; admission reconciliation remains the caller's responsibility.
export function readScopedReviewBatchSnapshot(
  storage: CoreStorage,
  receipt: ReviewBatchReceipt,
): FoundBatch | null {
  const children = readVerifiedChildren(storage, receipt)
  return children ? snapshotFromChildren(storage, receipt, children) : null
}

function readVerifiedChildren(
  storage: CoreStorage,
  receipt: ReviewBatchReceipt,
): readonly [VerifiedChild, VerifiedChild] | null {
  const first = scopedFirstTurn(storage, receipt.projectId, receipt.children[0])
  if (!first) return null
  const second = scopedFirstTurn(storage, receipt.projectId, receipt.children[1])
  return second ? [first, second] : null
}

// This only governs public links, not durable acceptance or the admission reservation.
function verifiedLink(storage: CoreStorage, receipt: ReviewBatchReceipt): ReviewBatchLink {
  if (!readVerifiedChildren(storage, receipt)) throw unavailable()
  return publicLink(receipt)
}

export function reviewBatchMethods(
  core: EventCore,
  storage: CoreStorage,
  provider: AgentProvider | undefined,
): MethodHandler[] {
  const hasRoom = () =>
    storage.countAcceptedReceipts(REVIEW_BATCH_COMMAND, MAX_REVIEW_BATCH_RECEIPTS) <
    MAX_REVIEW_BATCH_RECEIPTS
  const historyFull = () =>
    new BatchRefusal('rejected', 'Review batch history limit reached', { reason: 'history_limit' })
  let admission: Admission | null = null
  const read = (receipt: ReviewBatchReceipt) => readReviewBatchSnapshot(storage, receipt)
  const reservedFor = ({ projectId, runId }: Run) =>
    admission?.kind === 'reserved' && admission.projectId === projectId && admission.runId === runId
  const reconcile = (receipt: ReviewBatchReceipt) => {
    if (reservedFor(receipt)) admission = { kind: 'active', receipt }
  }

  return [
    method(getReviewBatchSupport, ({ projectId }, { session }) => {
      let status: ReviewBatchSupport = 'unavailable'
      try {
        const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
        if (
          admission?.kind !== 'reserved' &&
          session.scopes.includes('write') &&
          provider?.id === 'openai-review' &&
          project.success &&
          project.data.inspection.status === 'ok'
        ) {
          status = hasRoom() ? 'configured' : 'history_limit'
        }
      } catch {
        // The support probe must not log or expose SQLite/parser details.
      }
      return { status }
    }),
    method(startReviewBatch, (input, { session }) => {
      try {
        if (!session.scopes.includes('read')) {
          throw new BatchRefusal('forbidden', 'Review batches require read and write access')
        }
        const { projectId, runId } = input
        const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
        if (!project.success) throw refused('Project folder is not ready')
        if (project.data.id !== projectId) throw unavailable()
        const existing = core.findOutcome(runId, REVIEW_BATCH_COMMAND)
        if (existing) {
          if (existing.status === 'accepted') {
            const previous = ReviewBatchReceipt.safeParse(existing.result)
            if (!previous.success || previous.data.runId !== runId) throw unavailable()
            if (previous.data.projectId === projectId) {
              reconcile(previous.data)
              return verifiedLink(storage, previous.data)
            }
          }
          if (reservedFor(input)) throw unavailable()
          throw refused('Review batch ID is not available')
        }
        if (provider?.id !== 'openai-review') throw refused('Text review is unavailable')
        if (project.data.inspection.status !== 'ok') throw refused('Project folder is not ready')
        if (admission?.kind === 'reserved') {
          if (reservedFor(input)) throw unavailable()
          throw refused('Another review batch is unresolved')
        }
        if (admission?.kind === 'active' && !read(admission.receipt).phases.every(terminal)) {
          throw refused('A review batch is still active')
        }
        if (!hasRoom()) throw historyFull()

        // The core may throw after COMMIT while publishing its position. Reserve
        // before passing the admission boundary, even when the result is lost.
        admission = { kind: 'reserved', projectId, runId }
        const outcome = core.execute({
          id: runId,
          type: REVIEW_BATCH_COMMAND,
          payload: input,
          actor: { kind: 'user', id: session.id },
        })
        if (outcome.status !== 'accepted') {
          admission = null
          if (outcome.code === 'history_limit') throw historyFull()
          throw refused('Review batch was not started')
        }
        const receipt = validReceipt(outcome.result, input)
        if (!receipt) throw unavailable()
        reconcile(receipt)
        // A newly committed receipt was constructed internally with both first turns.
        // If the core instead found an existing outcome, prove the stored link again.
        return outcome.duplicate ? verifiedLink(storage, receipt) : publicLink(receipt)
      } catch (error) {
        if (error instanceof BatchRefusal) throw error
        throw unavailable()
      }
    }),
    method(getReviewBatch, ({ projectId, runId }): ReviewBatchSnapshot => {
      try {
        const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
        if (!project.success || project.data.id !== projectId) return { kind: 'unknown' }
        const outcome = core.findOutcome(runId, REVIEW_BATCH_COMMAND)
        const receipt =
          outcome?.status === 'accepted' ? validReceipt(outcome.result, { projectId, runId }) : null
        if (receipt) {
          reconcile(receipt)
          // Acceptance remains durable even if a session or its first turn is missing.
          return readScopedReviewBatchSnapshot(storage, receipt) ?? { kind: 'unknown' }
        }
        if (
          reservedFor({ projectId, runId }) &&
          outcome?.status === 'rejected' &&
          outcome.code !== 'duplicate_command_id'
        ) {
          // This durable rejection certifies that the reservation did not enqueue work.
          admission = null
        }
      } catch {
        // Keep any unresolved reservation. The caller may check again after the fault clears.
      }
      return { kind: 'unknown' }
    }),
  ]
}
