import { z } from 'zod'
import { AgentSessionId, MessageId, TurnId } from './agents.ts'
import { CommandId } from './commands.ts'
import { ProjectId } from './projects.ts'
import { defineMethod } from './rpc.ts'

export const MAX_REVIEW_BATCH_TEXT = 8_000

const reviewText = z
  .string()
  .max(MAX_REVIEW_BATCH_TEXT)
  .trim()
  .min(1)
  .refine((text) => text.isWellFormed() && !text.includes('\0'))

export const ReviewBatchScope = z.strictObject({ projectId: ProjectId, runId: CommandId })
export const ReviewBatchInput = ReviewBatchScope.extend({
  acknowledged: z.literal(true),
  texts: z.tuple([reviewText, reviewText]),
})

const child = z.strictObject({ sessionId: AgentSessionId, messageId: MessageId, turnId: TurnId })
export const ReviewBatchReceipt = ReviewBatchScope.extend({
  children: z.tuple([child, child]),
}).refine(
  ({ children: [first, second] }) =>
    first.sessionId !== second.sessionId &&
    first.messageId !== second.messageId &&
    first.turnId !== second.turnId,
)
export type ReviewBatchReceipt = z.infer<typeof ReviewBatchReceipt>

// Renderer summaries need transcript entry points, not internal message or turn identifiers.
export const ReviewBatchLink = ReviewBatchScope.extend({
  sessionIds: z
    .tuple([AgentSessionId, AgentSessionId])
    .refine(([first, second]) => first !== second),
})
export type ReviewBatchLink = z.infer<typeof ReviewBatchLink>

const phase = z.enum(['queued', 'running', 'completed', 'failed', 'interrupted', 'unavailable'])
export type ReviewBatchPhase = z.infer<typeof phase>

export const ReviewBatchSnapshot = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unknown') }),
  z.strictObject({
    kind: z.literal('found'),
    receipt: ReviewBatchLink,
    phases: z.tuple([phase, phase]),
  }),
])
export type ReviewBatchSnapshot = z.infer<typeof ReviewBatchSnapshot>

export const startReviewBatch = defineMethod({
  name: 'agent.reviewBatch.start',
  scope: 'write',
  replay: false,
  params: ReviewBatchInput,
  result: ReviewBatchLink,
})

export const getReviewBatch = defineMethod({
  name: 'agent.reviewBatch.get',
  scope: 'read',
  replay: false,
  params: ReviewBatchScope,
  result: ReviewBatchSnapshot,
})

const support = z.enum(['configured', 'history_limit', 'unavailable'])
export type ReviewBatchSupport = z.infer<typeof support>

export const getReviewBatchSupport = defineMethod({
  name: 'agent.reviewBatch.available',
  scope: 'read',
  replay: false,
  params: z.strictObject({ projectId: ProjectId }),
  result: z.strictObject({ status: support }),
})
