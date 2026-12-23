import {
  PROJECTS_COLLECTION,
  Project,
  RECENT_REVIEW_BATCH_LIMIT,
  ReviewBatchReceipt,
  listReviewBatches,
  type ReviewBatchHistory,
  type ReviewBatchHistoryItem,
} from '@braskit/contracts'
import { MAX_REVIEW_BATCH_RECEIPTS, type CoreStorage } from '@braskit/core'
import { method, type MethodHandler } from '@braskit/rpc'
import type { DatabaseSync } from 'node:sqlite'
import { readScopedReviewBatchSnapshot } from './review-batch.ts'

type Accepted = { receipt: ReviewBatchReceipt; acceptedAt: string }
const unavailable = (): ReviewBatchHistory => ({ kind: 'unavailable' })

/** Only this fixed accepted-pair index is read; never enumerate or return arbitrary receipts. */
export function reviewBatchHistoryMethod(db: DatabaseSync, storage: CoreStorage): MethodHandler {
  const recent = db.prepare(
    "SELECT command_id, position, received_at, CASE WHEN typeof(result) = 'text' AND length(CAST(result AS BLOB)) <= 4096 THEN result ELSE NULL END AS result FROM command_receipts WHERE type = 'agent.reviewBatch.start' AND outcome = 'accepted' ORDER BY position DESC, command_id DESC LIMIT ?",
  )

  return method(listReviewBatches, ({ projectId }, { session }): ReviewBatchHistory => {
    if (!session.scopes.includes('read')) return unavailable()
    try {
      const project = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
      if (!project.success || project.data.id !== projectId) return unavailable()

      // The immutable admission cap bounds this scan across all projects. Inspect only the
      // receipt links and dates; compute phases only for returned runs in this requested project.
      const rows = recent.all(MAX_REVIEW_BATCH_RECEIPTS + 1)
      if (rows.length > MAX_REVIEW_BATCH_RECEIPTS) return unavailable()
      const matching: Accepted[] = []
      const sessionIds = new Set<string>()
      const messageIds = new Set<string>()
      const turnIds = new Set<string>()
      let previousPosition = Infinity
      for (const row of rows) {
        if (
          typeof row.command_id !== 'string' ||
          typeof row.position !== 'number' ||
          !Number.isSafeInteger(row.position) ||
          row.position < 1 ||
          row.position >= previousPosition ||
          typeof row.received_at !== 'number' ||
          !Number.isSafeInteger(row.received_at) ||
          row.received_at < 0 ||
          typeof row.result !== 'string'
        )
          return unavailable()
        previousPosition = row.position
        const acceptedAt = new Date(row.received_at).toISOString()
        if (acceptedAt.length !== 24) return unavailable()
        const parsed = ReviewBatchReceipt.safeParse(JSON.parse(row.result))
        if (!parsed.success || parsed.data.runId !== row.command_id) return unavailable()
        for (const child of parsed.data.children) {
          if (
            sessionIds.has(child.sessionId) ||
            messageIds.has(child.messageId) ||
            turnIds.has(child.turnId)
          )
            return unavailable()
          sessionIds.add(child.sessionId)
          messageIds.add(child.messageId)
          turnIds.add(child.turnId)
        }
        if (parsed.data.projectId === projectId && matching.length <= RECENT_REVIEW_BATCH_LIMIT) {
          matching.push({ receipt: parsed.data, acceptedAt })
        }
      }
      const items: ReviewBatchHistoryItem[] = []
      for (const { receipt, acceptedAt } of matching.slice(0, RECENT_REVIEW_BATCH_LIMIT)) {
        const snapshot = readScopedReviewBatchSnapshot(storage, receipt)
        if (!snapshot) return unavailable()
        items.push({ receipt: snapshot.receipt, acceptedAt, phases: snapshot.phases })
      }
      return { kind: 'ready', items, more: matching.length > RECENT_REVIEW_BATCH_LIMIT }
    } catch {
      // A corrupt or unavailable local record is not an empty history or a raw SQL error.
      return unavailable()
    }
  })
}
