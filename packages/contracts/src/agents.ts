import { z } from 'zod'
import { defineCollectionQueryTopic, defineCollectionTopic } from './collections.ts'
import { defineDomainCommand } from './commands.ts'
import { ProjectId } from './projects.ts'
import { AuthSource, Capabilities, EffortLevel, PermissionModeId, ProviderId } from './providers.ts'
import { defineMethod } from './rpc.ts'
export const AgentSessionId = z.uuid()
export type AgentSessionId = z.infer<typeof AgentSessionId>
export const MessageId = z.uuid()
export type MessageId = z.infer<typeof MessageId>
export const TurnId = z.uuid()
export type TurnId = z.infer<typeof TurnId>
export const ItemId = z.uuid()
export type ItemId = z.infer<typeof ItemId>
export const RequestId = z.uuid()
export type RequestId = z.infer<typeof RequestId>
export const SendMode = z.enum(['turn', 'steer', 'queue', 'break'])
export type SendMode = z.infer<typeof SendMode>
export const MessageDelivery = z.enum([
  'queued',
  'sending',
  'sent',
  'accepted',
  'cancelled',
  'failed',
])
export type MessageDelivery = z.infer<typeof MessageDelivery>
export const AgentSessionStatus = z.enum([
  'idle',
  'starting',
  'running',
  'awaiting_human',
  'stalled',
  'interrupting',
  'error',
])
export type AgentSessionStatus = z.infer<typeof AgentSessionStatus>
export const TurnOutcome = z.enum(['success', 'interrupted', 'failed'])
export type TurnOutcome = z.infer<typeof TurnOutcome>
const nonneg = z.int().nonnegative()
const timestamp = z.iso.datetime()
const str200 = z.string().max(200)
const str300 = z.string().max(300)
const str500 = z.string().max(500)
const str1000 = z.string().max(1000)
const str2000 = z.string().max(2000)
const str4096 = z.string().max(4096)
const model = z.string().max(120)
const title = z.string().trim().min(1).max(120)
export const MAX_AGENT_MESSAGE_TEXT = 100_000
const messageText = z.string().min(1).max(MAX_AGENT_MESSAGE_TEXT)
const blockText = z.string().max(200_000)
const preview = z.string().max(16_384)
export const AppliedConfig = z.object({
  model: model.nullable(),
  effort: EffortLevel.nullable(),
  permissionMode: PermissionModeId.nullable(),
  authSource: AuthSource,
  agentVersion: z.string().max(40).nullable(),
})
export type AppliedConfig = z.infer<typeof AppliedConfig>
export const TurnUsage = z.object({
  inputTokens: nonneg,
  outputTokens: nonneg,
  cacheReadTokens: nonneg,
  cacheWriteTokens: nonneg,
})
export type TurnUsage = z.infer<typeof TurnUsage>
export const AgentSession = z.object({
  id: AgentSessionId,
  projectId: ProjectId,
  title: title.nullable(),
  // Monotonic durable rename event position; absent means the legacy initial title.
  titleRevision: z.int().positive().optional(),
  // The start of the first message, shown while there is no title.
  preview: z.string().max(120).nullable(),
  provider: ProviderId,
  accountId: z.string().max(120).nullable(),
  cwd: z.string().min(1).max(4096),
  capabilities: Capabilities,
  requested: z.object({
    model: model.nullable(),
    effort: EffortLevel.nullable(),
    permissionMode: PermissionModeId,
  }),
  applied: AppliedConfig.nullable(),
  providerSessionId: z.string().max(200).nullable(),
  status: AgentSessionStatus,
  activeTurnId: TurnId.nullable(),
  // When the provider began the active turn; null until it does, whatever the status says.
  activeTurnStartedAt: timestamp.nullable(),
  stalled: z.object({ phase: z.string().max(32), since: timestamp }).nullable(),
  queue: z.object({ count: nonneg, paused: z.boolean() }),
  pendingRequests: nonneg,
  // Awaiting provider shutdown, even if its last turn finishes before its process closes.
  stopPending: z.literal(true).optional(),
  stopId: z.uuid().optional(),
  nextSeq: nonneg,
  usage: TurnUsage.extend({ costUsd: z.number().nonnegative().nullable(), turns: nonneg }),
  lastError: z
    .object({ code: z.string().max(64), message: str1000, retryable: z.boolean() })
    .nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  lastActivityAt: timestamp,
})
export type AgentSession = z.infer<typeof AgentSession>
export const AgentRequestBody = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('approval'),
    toolName: z.string().max(120),
    toolCallItemId: ItemId.nullable(),
    title: str300.nullable(),
    description: str2000.nullable(),
    input: preview,
    reason: str500.nullable(),
    blockedPath: str4096.nullable(),
    canAllowForSession: z.boolean(),
    // The provider asked for the safer answer: the interface must not allow it in one keystroke.
    defaultDeny: z.boolean(),
  }),
  z.object({
    type: z.literal('question'),
    questions: z
      .array(
        z.object({
          question: str1000,
          header: z.string().max(60),
          multiSelect: z.boolean(),
          options: z
            .array(
              z.object({
                label: str200,
                description: str1000,
                preview: z.string().max(4000).nullable(),
              }),
            )
            .min(2)
            .max(4),
        }),
      )
      .min(1)
      .max(4),
  }),
  z.object({
    type: z.literal('plan'),
    plan: z.string().max(100_000),
    suggestedModes: z.array(PermissionModeId).max(6),
  }),
])
export type AgentRequestBody = z.infer<typeof AgentRequestBody>
export const RequestResponse = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('approval'),
    decision: z.enum(['allow_once', 'allow_session', 'deny']),
    message: str2000.nullable(),
    interrupt: z.boolean(),
  }),
  z.object({
    type: z.literal('question'),
    answers: z.record(z.string().max(1000), z.string().max(4000)),
    dismissed: z.boolean(),
  }),
  z.object({
    type: z.literal('plan'),
    decision: z.enum(['approve', 'reject']),
    message: str2000.nullable(),
    nextPermissionMode: PermissionModeId.nullable(),
  }),
])
export type RequestResponse = z.infer<typeof RequestResponse>
const itemBase = {
  id: ItemId,
  sessionId: AgentSessionId,
  turnId: TurnId.nullable(),
  seq: nonneg,
  createdAt: timestamp,
  parentToolCallItemId: ItemId.nullable(),
}
// A message is shown under the id its sender chose, so the optimistic copy and the stored item match.
const userMessage = z
  .object({
    ...itemBase,
    kind: z.literal('user_message'),
    messageId: MessageId,
    text: messageText,
    mode: SendMode,
    delivery: MessageDelivery,
    deliveryReason: str200.nullable(),
    queueOrder: z.int().nullable(),
    retryOfTurnId: TurnId.optional(),
  })
  .refine((item) => item.id === item.messageId, {
    path: ['id'],
    message: 'A user message item must have the id of its message',
  })
export const AgentItem = z.discriminatedUnion('kind', [
  userMessage,
  z.object({ ...itemBase, kind: z.literal('assistant_text'), text: blockText }),
  z.object({ ...itemBase, kind: z.literal('thinking'), text: blockText }),
  z.object({
    ...itemBase,
    kind: z.literal('tool_call'),
    name: z.string().max(120),
    title: str300.nullable(),
    input: preview,
    status: z.enum(['running', 'ok', 'error', 'denied', 'cancelled']),
    output: preview.nullable(),
    truncated: z.boolean(),
    completedAt: timestamp.nullable(),
  }),
  z.object({
    ...itemBase,
    kind: z.literal('request'),
    requestId: RequestId,
    body: AgentRequestBody,
    status: z.enum(['pending', 'answered', 'resolved', 'expired', 'cancelled']),
    response: RequestResponse.nullable(),
  }),
  z.object({
    ...itemBase,
    kind: z.literal('notice'),
    level: z.enum(['info', 'warning', 'error']),
    code: z.string().max(64),
    message: str1000,
    data: z.json().nullable(),
  }),
  z.object({
    ...itemBase,
    kind: z.literal('turn_end'),
    outcome: TurnOutcome,
    durationMs: nonneg.nullable(),
    usage: TurnUsage.nullable(),
    costUsd: z.number().nonnegative().nullable(),
    error: z.object({ code: z.string().max(64), message: str1000 }).nullable(),
  }),
])
export type AgentItem = z.infer<typeof AgentItem>
// Only an actual tool-free provider failure is retryable through the product RPC.
// Startup, shutdown and unavailable project outcomes share the generic failure code
// for older journals, but their sanitized messages are deliberately different.
export const reviewTurnFailure = { code: 'agent_failed', message: 'Agent turn failed.' } as const
export function isRetryableReviewFailure(item: AgentItem | undefined) {
  return (
    item?.kind === 'turn_end' &&
    item.outcome === 'failed' &&
    item.turnId !== null &&
    item.error?.code === reviewTurnFailure.code &&
    item.error.message === reviewTurnFailure.message
  )
}

export const AgentRequest = z.object({
  id: RequestId,
  sessionId: AgentSessionId,
  projectId: ProjectId,
  itemId: ItemId,
  type: z.enum(['approval', 'question', 'plan']),
  summary: str300,
  openedAt: timestamp,
})
export type AgentRequest = z.infer<typeof AgentRequest>
export const AGENT_SESSIONS_COLLECTION = 'agent_sessions'
export const AGENT_ITEMS_COLLECTION = 'agent_items'
export const AGENT_REQUESTS_COLLECTION = 'agent_requests'
export const agentSessionsTopic = defineCollectionTopic({
  name: 'agent.sessions',
  scope: 'read',
  collection: AGENT_SESSIONS_COLLECTION,
  entity: AgentSession,
})
export const agentRequestsTopic = defineCollectionTopic({
  name: 'agent.requests',
  scope: 'read',
  collection: AGENT_REQUESTS_COLLECTION,
  entity: AgentRequest,
})
const sessionRef = z.object({ sessionId: AgentSessionId })
export const agentTranscriptTopic = defineCollectionQueryTopic({
  name: 'agent.transcript',
  scope: 'read',
  collection: AGENT_ITEMS_COLLECTION,
  entity: AgentItem,
  params: z.strictObject({ sessionId: AgentSessionId }),
  match: (params, item) => item.sessionId === params.sessionId,
})
export const createAgentSession = defineDomainCommand({
  name: 'agent.session.create',
  scope: 'write',
  input: z.object({
    projectId: ProjectId,
    provider: ProviderId,
    title: title.nullable().optional(),
    model: model.nullable().optional(),
    effort: EffortLevel.nullable().optional(),
    permissionMode: PermissionModeId.optional(),
  }),
  result: sessionRef,
})
export const renameAgentSession = defineDomainCommand({
  name: 'agent.session.rename',
  scope: 'write',
  input: sessionRef.extend({ title: title.nullable() }),
})
export const deleteAgentSession = defineDomainCommand({
  name: 'agent.session.delete',
  scope: 'write',
  input: sessionRef,
})
export const stopAgentSession = defineDomainCommand({
  name: 'agent.session.stop',
  scope: 'write',
  input: sessionRef,
})
export const configureAgentSession = defineDomainCommand({
  name: 'agent.session.configure',
  scope: 'write',
  input: sessionRef.extend({
    model: model.nullable().optional(),
    effort: EffortLevel.nullable().optional(),
    permissionMode: PermissionModeId.optional(),
  }),
})
export const sendAgentMessage = defineDomainCommand({
  name: 'agent.message.send',
  scope: 'write',
  input: sessionRef.extend({ messageId: MessageId, text: messageText, mode: SendMode }),
  result: z.object({ messageId: MessageId, delivery: MessageDelivery }),
})
export const cancelAgentMessage = defineDomainCommand({
  name: 'agent.message.cancel',
  scope: 'write',
  input: sessionRef.extend({ messageId: MessageId }),
})
export const interruptAgentTurn = defineDomainCommand({
  name: 'agent.turn.interrupt',
  scope: 'write',
  input: sessionRef,
})
export const retryAgentTurn = defineDomainCommand({
  name: 'agent.turn.retry',
  scope: 'write',
  input: sessionRef.extend({ turnId: TurnId }),
  result: z.object({ messageId: MessageId }),
})
export const resumeAgentQueue = defineDomainCommand({
  name: 'agent.queue.resume',
  scope: 'write',
  input: sessionRef,
})
export const answerAgentRequest = defineDomainCommand({
  name: 'agent.request.answer',
  scope: 'write',
  input: sessionRef.extend({ requestId: RequestId, response: RequestResponse }),
})
// Reports server configuration only; it does not check a provider account or API access.
export const getReviewAvailability = defineMethod({
  name: 'agent.review_availability',
  scope: 'read',
  params: z.strictObject({}),
  result: z.strictObject({ configured: z.boolean() }),
})
// A read, not a command: it changes nothing and has no event.
export const MAX_REVIEW_USAGE_LEASE_MS = 300_000
export const MAX_REVIEW_USAGE_RETAINED_SESSIONS = 32
export const ReviewUsageScope = z.strictObject({
  projectId: ProjectId,
  sessionId: AgentSessionId,
  turnId: TurnId,
})
export type ReviewUsageScope = z.infer<typeof ReviewUsageScope>
// Defensive report bounds, not model or account quotas.
const maxMeasuredTokens = 10_000_000
const measuredTokenCount = z.int().min(0).max(maxMeasuredTokens)
export const ReviewTokenUsage = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unavailable') }),
  z.strictObject({
    kind: z.literal('reported'),
    inputTokens: measuredTokenCount,
    outputTokens: measuredTokenCount,
    validForMs: z.int().min(1).max(MAX_REVIEW_USAGE_LEASE_MS),
  }),
])
export type ReviewTokenUsage = z.infer<typeof ReviewTokenUsage>

export const getReviewTokenUsage = defineMethod({
  name: 'agent.reviewUsage.get',
  scope: 'read',
  replay: false,
  params: ReviewUsageScope,
  result: ReviewTokenUsage,
})

const projectMeasuredTokenCount = z
  .int()
  .min(0)
  .max(maxMeasuredTokens * MAX_REVIEW_USAGE_RETAINED_SESSIONS)
export const ProjectReviewTokenUsage = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unavailable') }),
  z.strictObject({
    kind: z.literal('reported'),
    contributingSessions: z.int().min(1).max(MAX_REVIEW_USAGE_RETAINED_SESSIONS),
    inputTokens: projectMeasuredTokenCount,
    outputTokens: projectMeasuredTokenCount,
    validForMs: z.int().min(1).max(MAX_REVIEW_USAGE_LEASE_MS),
  }),
])
export type ProjectReviewTokenUsage = z.infer<typeof ProjectReviewTokenUsage>

// Only the local, retained measurement snapshot for one explicit project.
export const getProjectReviewTokenUsage = defineMethod({
  name: 'agent.reviewUsage.project',
  scope: 'read',
  replay: false,
  params: z.strictObject({ projectId: ProjectId }),
  result: ProjectReviewTokenUsage,
})

export const listAgentHistory = defineMethod({
  name: 'agent.history',
  scope: 'read',
  params: sessionRef.extend({ beforeSeq: nonneg, limit: z.int().min(1).max(200) }),
  result: z.object({ items: z.array(AgentItem).max(200), hasMore: z.boolean() }),
})
export const AgentRejection = z.enum([
  'session_not_found',
  'project_not_found',
  'provider_unknown',
  'session_busy',
  'not_running',
  'message_exists',
  'message_not_queued',
  'request_not_pending',
  'response_mismatch',
  'turn_not_retryable',
  'mode_unsupported',
  'queue_not_paused',
  'title_conflict',
  'title_unchanged',
])
export type AgentRejection = z.infer<typeof AgentRejection>
