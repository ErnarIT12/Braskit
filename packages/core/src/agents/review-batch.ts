import {
  PROJECTS_COLLECTION,
  Project,
  ReviewBatchInput,
  ReviewBatchReceipt,
} from '@braskit/contracts'
import { command, type CommandSpec } from '../types.ts'
import { AGENT_EFFECTS, agentEffect, agentEvent, reject } from './sessions.ts'
import { readOnlyReviewCapabilities } from './review-capabilities.ts'
import type { DeliverPayload } from './queue.ts'

export const REVIEW_BATCH_COMMAND = 'agent.reviewBatch.start'
export const MAX_REVIEW_BATCH_RECEIPTS = 1_024

// One decision commits both sessions, both first turns and the bounded receipt.
// Keep the journal and outbox on existing schemas; no durable scheduler is introduced.
export const reviewBatchCommands: Record<string, CommandSpec> = {
  [REVIEW_BATCH_COMMAND]: command(ReviewBatchInput, (input, ctx) => {
    if (ctx.actor.kind !== 'user' || ctx.commandId !== input.runId) {
      return reject('mode_unsupported', 'Invalid review batch owner')
    }
    // Limit admission in the same transaction as both effects and the immutable receipt.
    const accepted = ctx.countAcceptedReceipts(REVIEW_BATCH_COMMAND, MAX_REVIEW_BATCH_RECEIPTS)
    if (accepted >= MAX_REVIEW_BATCH_RECEIPTS) {
      return {
        kind: 'reject',
        code: 'history_limit',
        message: 'Review batch history limit reached',
      }
    }
    const { projectId, runId, texts } = input
    const project = Project.safeParse(ctx.read.get(PROJECTS_COLLECTION, projectId))
    if (!project.success || project.data.inspection.status !== 'ok') {
      return reject('project_not_found', 'Project folder is not ready')
    }
    const issue = (text: string) => {
      const sessionId = ctx.newId()
      const messageId = ctx.newId()
      const turnId = ctx.newId()
      const delivery: DeliverPayload = { sessionId, messageId, turnId, delivery: 'turn' }
      return {
        link: { sessionId, messageId, turnId },
        events: [
          agentEvent('agent.session_created', {
            sessionId,
            projectId,
            provider: 'openai-review',
            cwd: project.data.path,
            title: null,
            capabilities: readOnlyReviewCapabilities,
            requested: { model: null, effort: null, permissionMode: 'read-only' },
          }),
          agentEvent('agent.message_submitted', {
            sessionId,
            item: {
              kind: 'user_message',
              id: messageId,
              messageId,
              sessionId,
              turnId,
              seq: 0,
              createdAt: new Date(ctx.now).toISOString(),
              parentToolCallItemId: null,
              text,
              mode: 'turn',
              delivery: 'sending',
              deliveryReason: null,
              queueOrder: null,
            },
          }),
        ],
        effect: agentEffect(AGENT_EFFECTS.deliver, delivery),
      }
    }

    const first = issue(texts[0])
    const second = issue(texts[1])
    const result = ReviewBatchReceipt.parse({
      runId,
      projectId,
      children: [first.link, second.link],
    })
    return {
      kind: 'accept',
      result,
      events: [...first.events, ...second.events],
      effects: [first.effect, second.effect],
    }
  }),
}
