import { z } from 'zod'
import { AgentSessionId, type AgentSession } from './agents.ts'
import { ProjectId } from './projects.ts'
import { defineMethod } from './rpc.ts'
export const MAX_REVIEW_SESSION_TITLE_UNITS = 120
const previousTitle = z
  .string()
  .min(1)
  .max(MAX_REVIEW_SESSION_TITLE_UNITS)
  .refine((s) => s === s.trim())
  .nullable()
export const ReviewSessionTitle = z
  .string()
  .min(1)
  .max(MAX_REVIEW_SESSION_TITLE_UNITS)
  .refine((s) => s === s.trim() && s.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s))
export const RenameReviewSessionInput = z.strictObject({
  projectId: ProjectId,
  sessionId: AgentSessionId,
  expectedTitle: previousTitle,
  expectedTitleRevision: z.int().nonnegative(),
  title: ReviewSessionTitle,
})
export type RenameReviewSessionInput = z.infer<typeof RenameReviewSessionInput>
export const RenameReviewSessionResult = z.strictObject({
  projectId: ProjectId,
  sessionId: AgentSessionId,
  title: ReviewSessionTitle,
  position: z.int().positive(),
})
export const renameReviewSession = defineMethod({
  name: 'agent.reviewSession.rename',
  scope: 'write',
  replay: false,
  params: RenameReviewSessionInput,
  result: RenameReviewSessionResult,
})
export function reviewSessionRenamable(s: AgentSession): boolean {
  return (
    s.provider === 'openai-review' &&
    s.requested?.permissionMode === 'read-only' &&
    s.requested.model === null &&
    s.requested.effort === null &&
    s.status === 'idle' &&
    s.activeTurnId === null &&
    !s.stopPending &&
    s.queue?.count === 0 &&
    s.pendingRequests === 0
  )
}
