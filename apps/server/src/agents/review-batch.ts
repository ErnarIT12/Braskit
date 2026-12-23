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

function phase(
  storage: CoreStorage,
  projectId: string,
  link: ReviewBatchReceipt['children'][number],
): ReviewBatchPhase {
  const { sessionId, messageId, turnId } = link
  const session = AgentSession.safeParse(storage.get(AGENT_SESSIONS_COLLECTION, sessionId))
  const message = AgentItem.safeParse(storage.get(AGENT_ITEMS_COLLECTION, messageId))
  if (
    !session.success ||
    session.data.projectId !== projectId ||
    session.data.provider !== 'openai-review' ||
    !message.success ||
    message.data.kind !== 'user_message' ||
    message.data.sessionId !== sessionId ||
    message.data.turnId !== turnId
  ) {
    return 'unavailable'
  }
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
    end.data.turnId === turnId
  ) {
    return end.data.outcome === 'success' ? 'completed' : end.data.outcome
  }
  if (ends.length !== 0 || session.data.activeTurnId !== turnId) return 'unavailable'
  const { status, activeTurnStartedAt } = session.data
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
  const read = (receipt: ReviewBatchReceipt): FoundBatch => ({
    kind: 'found',
    receipt: publicLink(receipt),
    phases: [
      phase(storage, receipt.projectId, receipt.children[0]),
      phase(storage, receipt.projectId, receipt.children[1]),
    ],
  })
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
        const existing = core.findOutcome(runId, REVIEW_BATCH_COMMAND)
        if (existing) {
          const previous =
            existing.status === 'accepted' ? validReceipt(existing.result, input) : null
          if (previous) {
            reconcile(previous)
            return publicLink(previous)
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
        return publicLink(receipt)
      } catch (error) {
        if (error instanceof BatchRefusal) throw error
        throw unavailable()
      }
    }),
    method(getReviewBatch, ({ projectId, runId }): ReviewBatchSnapshot => {
      try {
        if (!storage.get(PROJECTS_COLLECTION, projectId)) return { kind: 'unknown' }
        const outcome = core.findOutcome(runId, REVIEW_BATCH_COMMAND)
        const receipt =
          outcome?.status === 'accepted' ? validReceipt(outcome.result, { projectId, runId }) : null
        if (receipt) {
          reconcile(receipt)
          return read(receipt)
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
