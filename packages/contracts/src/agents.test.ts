import { expect, test } from 'vitest'
import type { z } from 'zod'
import {
  AGENT_ITEMS_COLLECTION,
  AGENT_REQUESTS_COLLECTION,
  AGENT_SESSIONS_COLLECTION,
  AgentItem,
  AgentRejection,
  AgentRequest,
  AgentRequestBody,
  AgentSession,
  AgentSessionId,
  AgentSessionStatus,
  AppliedConfig,
  ItemId,
  MessageDelivery,
  MessageId,
  RequestId,
  RequestResponse,
  SendMode,
  TurnId,
  TurnOutcome,
  TurnUsage,
  agentRequestsTopic,
  agentSessionsTopic,
  agentTranscriptTopic,
  answerAgentRequest,
  cancelAgentMessage,
  configureAgentSession,
  createAgentSession,
  deleteAgentSession,
  interruptAgentTurn,
  listAgentHistory,
  renameAgentSession,
  resumeAgentQueue,
  retryAgentTurn,
  sendAgentMessage,
  stopAgentSession,
} from './agents.ts'
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const sessionId = uuid(1)
const projectId = uuid(2)
const turnId = uuid(3)
const itemId = uuid(4)
const requestId = uuid(5)
const commandId = uuid(6)
const messageId = uuid(7)
const timestamp = '2026-01-01T00:00:00Z'
const text = (length: number) => 'x'.repeat(length)
// Accepts exactly `max` characters and rejects one more.
function expectMax(accepts: (value: string) => boolean, max: number) {
  expect(accepts(text(max))).toBe(true)
  expect(accepts(text(max + 1))).toBe(false)
}
const session = {
  id: sessionId,
  projectId,
  title: 'Fix the build',
  preview: null,
  provider: 'claude',
  accountId: null,
  cwd: '/projects/app',
  capabilities: {
    transcript: 'structured',
    resume: true,
    fork: false,
    rollback: false,
    steer: 'immediate',
    interrupt: true,
    approvals: true,
    questions: true,
    planMode: true,
    images: false,
    subagents: true,
    usage: 'cost',
    rateLimitSignals: true,
    modelSwitch: true,
    effortSwitch: true,
    permissionModes: [{ id: 'default', risk: 'supervised' }],
  },
  requested: { model: null, effort: null, permissionMode: 'default' },
  applied: {
    model: 'sonnet',
    effort: 'high',
    permissionMode: 'default',
    authSource: 'api_key',
    agentVersion: '2.1.337',
  },
  providerSessionId: 'provider-session',
  status: 'running',
  activeTurnId: turnId,
  activeTurnStartedAt: timestamp,
  stalled: { phase: 'stream', since: timestamp },
  queue: { count: 1, paused: false },
  pendingRequests: 0,
  nextSeq: 7,
  usage: {
    inputTokens: 1,
    outputTokens: 2,
    cacheReadTokens: 3,
    cacheWriteTokens: 4,
    costUsd: 0.5,
    turns: 1,
  },
  lastError: { code: 'process_exit', message: 'The process exited.', retryable: true },
  createdAt: timestamp,
  updatedAt: timestamp,
  lastActivityAt: timestamp,
} as const
const base = {
  id: itemId,
  sessionId,
  turnId,
  seq: 0,
  createdAt: timestamp,
  parentToolCallItemId: null,
}
const usage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }
const approvalBody = {
  type: 'approval',
  toolName: 'Bash',
  toolCallItemId: itemId,
  title: 'Run a command',
  description: 'Runs a command in the project.',
  input: '{"command":"ls"}',
  reason: 'Not on the allow list.',
  blockedPath: '/projects/app',
  canAllowForSession: true,
  defaultDeny: false,
} as const
const question = {
  question: 'Which database?',
  header: 'Database',
  multiSelect: false,
  options: [
    { label: 'SQLite', description: 'Embedded.', preview: null },
    { label: 'Postgres', description: 'Server.', preview: 'docker run postgres' },
  ],
}
const questionBody = { type: 'question', questions: [question] } as const
const planBody = { type: 'plan', plan: '1. Do it', suggestedModes: ['acceptEdits'] } as const
const userMessage = {
  ...base,
  id: messageId,
  kind: 'user_message',
  messageId,
  text: 'Hello',
  mode: 'turn',
  delivery: 'queued',
  deliveryReason: null,
  queueOrder: 0,
} as const
const toolCall = {
  ...base,
  kind: 'tool_call',
  name: 'Bash',
  title: null,
  input: '{}',
  status: 'running',
  output: null,
  truncated: false,
  completedAt: null,
} as const
const requestItem = {
  ...base,
  kind: 'request',
  requestId,
  body: approvalBody,
  status: 'pending',
  response: null,
} as const
const notice = {
  ...base,
  kind: 'notice',
  level: 'info',
  code: 'retry',
  message: 'Retrying.',
  data: null,
} as const
const turnEnd = {
  ...base,
  kind: 'turn_end',
  outcome: 'success',
  durationMs: 1200,
  usage,
  costUsd: 0.01,
  error: null,
} as const
const items = [
  userMessage,
  { ...base, kind: 'assistant_text', text: 'Hi' },
  { ...base, kind: 'thinking', text: 'Hmm' },
  toolCall,
  requestItem,
  notice,
  turnEnd,
] as const
const request = {
  id: requestId,
  sessionId,
  projectId,
  itemId,
  type: 'approval',
  summary: 'Run ls',
  openedAt: timestamp,
} as const
test('identifies application objects by uuid', () => {
  for (const schema of [AgentSessionId, MessageId, TurnId, ItemId, RequestId]) {
    expect(schema.parse(sessionId)).toBe(sessionId)
    expect(schema.safeParse('not-a-uuid').success).toBe(false)
    expect(schema.safeParse(`${sessionId}0`).success).toBe(false)
    expect(schema.safeParse('').success).toBe(false)
  }
})
test('lists the literals of the enumerations', () => {
  expect(SendMode.options).toEqual(['turn', 'steer', 'queue', 'break'])
  expect(MessageDelivery.options).toEqual([
    'queued',
    'sending',
    'sent',
    'accepted',
    'cancelled',
    'failed',
  ])
  expect(AgentSessionStatus.options).toEqual([
    'idle',
    'starting',
    'running',
    'awaiting_human',
    'stalled',
    'interrupting',
    'error',
  ])
  expect(TurnOutcome.options).toEqual(['success', 'interrupted', 'failed'])
})
test('validates the applied configuration', () => {
  expect(AppliedConfig.parse(session.applied)).toEqual(session.applied)
  const empty = {
    model: null,
    effort: null,
    permissionMode: null,
    authSource: 'unknown',
    agentVersion: null,
  }
  expect(AppliedConfig.parse(empty)).toEqual(empty)
  expectMax((model) => AppliedConfig.safeParse({ ...empty, model }).success, 120)
  expectMax((agentVersion) => AppliedConfig.safeParse({ ...empty, agentVersion }).success, 40)
  expect(AppliedConfig.safeParse({ ...empty, effort: 'ultra' }).success).toBe(false)
  expect(AppliedConfig.safeParse({ ...empty, permissionMode: '1a' }).success).toBe(false)
  expect(AppliedConfig.safeParse({ ...empty, authSource: 'token' }).success).toBe(false)
})
test.each([-1, 1.5, Number.NaN, '1'])('rejects turn token count %j', (value) => {
  for (const key of Object.keys(usage))
    expect(TurnUsage.safeParse({ ...usage, [key]: value }).success).toBe(false)
})
test('accepts zero turn token counts', () => {
  const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  expect(TurnUsage.parse(zero)).toEqual(zero)
})
test('validates a session', () => {
  expect(AgentSession.parse(session)).toEqual(session)
  const idle = {
    ...session,
    title: null,
    preview: 'Hello',
    applied: null,
    providerSessionId: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    stalled: null,
    usage: { ...session.usage, costUsd: null },
    lastError: null,
  }
  expect(AgentSession.parse(idle)).toEqual(idle)
})
test('trims and bounds the session title', () => {
  expect(AgentSession.parse({ ...session, title: '  Fix  ' }).title).toBe('Fix')
  expect(AgentSession.safeParse({ ...session, title: '' }).success).toBe(false)
  expect(AgentSession.safeParse({ ...session, title: '   ' }).success).toBe(false)
  expectMax((title) => AgentSession.safeParse({ ...session, title }).success, 120)
})
test('bounds the text fields of a session', () => {
  expectMax((preview) => AgentSession.safeParse({ ...session, preview }).success, 120)
  expectMax((accountId) => AgentSession.safeParse({ ...session, accountId }).success, 120)
  expectMax((cwd) => AgentSession.safeParse({ ...session, cwd }).success, 4096)
  expect(AgentSession.safeParse({ ...session, cwd: '' }).success).toBe(false)
  expectMax(
    (providerSessionId) => AgentSession.safeParse({ ...session, providerSessionId }).success,
    200,
  )
  expectMax(
    (model) =>
      AgentSession.safeParse({ ...session, requested: { ...session.requested, model } }).success,
    120,
  )
  expectMax(
    (phase) =>
      AgentSession.safeParse({ ...session, stalled: { ...session.stalled, phase } }).success,
    32,
  )
  expectMax(
    (code) =>
      AgentSession.safeParse({ ...session, lastError: { ...session.lastError, code } }).success,
    64,
  )
  expectMax(
    (message) =>
      AgentSession.safeParse({ ...session, lastError: { ...session.lastError, message } }).success,
    1000,
  )
})
test('rejects a session with a malformed identity, date or number', () => {
  const rejects = (patch: object) =>
    expect(AgentSession.safeParse({ ...session, ...patch }).success).toBe(false)
  rejects({ id: 'x' })
  rejects({ projectId: 'x' })
  rejects({ activeTurnId: 'x' })
  rejects({ activeTurnStartedAt: 'recently' })
  rejects({ activeTurnStartedAt: undefined })
  rejects({ provider: 'Claude' })
  rejects({ status: 'paused' })
  rejects({ requested: { ...session.requested, permissionMode: null } })
  rejects({ requested: { ...session.requested, effort: 'ultra' } })
  rejects({ stalled: { ...session.stalled, since: 'recently' } })
  rejects({ queue: { count: 1.5, paused: false } })
  rejects({ queue: { count: -1, paused: false } })
  rejects({ queue: { count: 1 } })
  rejects({ pendingRequests: -1 })
  rejects({ pendingRequests: 0.5 })
  rejects({ nextSeq: -1 })
  rejects({ nextSeq: 1.5 })
  rejects({ usage: { ...session.usage, turns: 1.5 } })
  rejects({ usage: { ...session.usage, turns: -1 } })
  rejects({ usage: { ...session.usage, costUsd: -0.01 } })
  rejects({ usage: { ...session.usage, inputTokens: 1.5 } })
  rejects({ lastError: { ...session.lastError, retryable: 'yes' } })
  rejects({ createdAt: 'yesterday' })
  rejects({ updatedAt: 'yesterday' })
  rejects({ lastActivityAt: 'yesterday' })
  rejects({ capabilities: { ...session.capabilities, permissionModes: [] } })
})
test('validates an approval request body', () => {
  expect(AgentRequestBody.parse(approvalBody)).toEqual(approvalBody)
  const bare = {
    ...approvalBody,
    toolCallItemId: null,
    title: null,
    description: null,
    reason: null,
    blockedPath: null,
  }
  expect(AgentRequestBody.parse(bare)).toEqual(bare)
  const accepts = (patch: object) =>
    AgentRequestBody.safeParse({ ...approvalBody, ...patch }).success
  expectMax((toolName) => accepts({ toolName }), 120)
  expectMax((title) => accepts({ title }), 300)
  expectMax((description) => accepts({ description }), 2000)
  expectMax((input) => accepts({ input }), 16_384)
  expectMax((reason) => accepts({ reason }), 500)
  expectMax((blockedPath) => accepts({ blockedPath }), 4096)
  expect(accepts({ toolCallItemId: 'x' })).toBe(false)
  expect(accepts({ canAllowForSession: undefined })).toBe(false)
  expect(accepts({ defaultDeny: undefined })).toBe(false)
})
test('validates a question request body', () => {
  expect(AgentRequestBody.parse(questionBody)).toEqual(questionBody)
  const accepts = (patch: object) =>
    AgentRequestBody.safeParse({ type: 'question', questions: [{ ...question, ...patch }] }).success
  expectMax((value) => accepts({ question: value }), 1000)
  expectMax((header) => accepts({ header }), 60)
  const option = (patch: object) => ({ ...question.options[0], ...patch })
  const withOptions = (options: unknown[]) => accepts({ options })
  expectMax((label) => withOptions([option({ label }), option({})]), 200)
  expectMax((description) => withOptions([option({ description }), option({})]), 1000)
  expectMax((preview) => withOptions([option({ preview }), option({})]), 4000)
  expect(accepts({ multiSelect: 'no' })).toBe(false)
})
test('bounds the number of questions and options', () => {
  const option = question.options[0]
  const withOptions = (count: number) =>
    AgentRequestBody.safeParse({
      type: 'question',
      questions: [{ ...question, options: Array.from({ length: count }, () => option) }],
    }).success
  expect([1, 2, 3, 4, 5].map(withOptions)).toEqual([false, true, true, true, false])
  const withQuestions = (count: number) =>
    AgentRequestBody.safeParse({
      type: 'question',
      questions: Array.from({ length: count }, () => question),
    }).success
  expect([0, 1, 4, 5].map(withQuestions)).toEqual([false, true, true, false])
})
test('validates a plan request body', () => {
  expect(AgentRequestBody.parse(planBody)).toEqual(planBody)
  const accepts = (patch: object) => AgentRequestBody.safeParse({ ...planBody, ...patch }).success
  expectMax((plan) => accepts({ plan }), 100_000)
  expect(accepts({ suggestedModes: Array.from({ length: 6 }, () => 'plan') })).toBe(true)
  expect(accepts({ suggestedModes: Array.from({ length: 7 }, () => 'plan') })).toBe(false)
  expect(accepts({ suggestedModes: ['1a'] })).toBe(false)
})
test('rejects a request body of an unknown type', () => {
  expect(AgentRequestBody.safeParse({ ...planBody, type: 'other' }).success).toBe(false)
  expect(AgentRequestBody.safeParse({ ...planBody, type: 'question' }).success).toBe(false)
  expect(AgentRequestBody.safeParse({ ...questionBody, type: 'approval' }).success).toBe(false)
  expect(AgentRequestBody.safeParse({ ...planBody, type: undefined }).success).toBe(false)
})
const approvalResponse = {
  type: 'approval',
  decision: 'allow_once',
  message: null,
  interrupt: false,
} as const
const questionResponse = {
  type: 'question',
  answers: { Database: 'SQLite' },
  dismissed: false,
} as const
const planResponse = {
  type: 'plan',
  decision: 'approve',
  message: null,
  nextPermissionMode: 'acceptEdits',
} as const
test.each([approvalResponse, questionResponse, planResponse])(
  'validates a $type response',
  (response) => expect(RequestResponse.parse(response)).toEqual(response),
)
test('rejects a response whose type does not match its fields', () => {
  expect(RequestResponse.safeParse({ ...approvalResponse, type: 'plan' }).success).toBe(false)
  expect(RequestResponse.safeParse({ ...approvalResponse, type: 'question' }).success).toBe(false)
  expect(RequestResponse.safeParse({ ...questionResponse, type: 'approval' }).success).toBe(false)
  expect(RequestResponse.safeParse({ ...planResponse, type: 'approval' }).success).toBe(false)
  expect(RequestResponse.safeParse({ ...planResponse, type: 'other' }).success).toBe(false)
  expect(RequestResponse.safeParse({ ...planResponse, type: undefined }).success).toBe(false)
})
test('validates the decisions of a response', () => {
  const approval = (patch: object) =>
    RequestResponse.safeParse({ ...approvalResponse, ...patch }).success
  for (const decision of ['allow_once', 'allow_session', 'deny'])
    expect(approval({ decision })).toBe(true)
  expect(approval({ decision: 'approve' })).toBe(false)
  expect(approval({ interrupt: undefined })).toBe(false)
  expectMax((message) => approval({ message }), 2000)
  const plan = (patch: object) => RequestResponse.safeParse({ ...planResponse, ...patch }).success
  for (const decision of ['approve', 'reject']) expect(plan({ decision })).toBe(true)
  expect(plan({ decision: 'deny' })).toBe(false)
  expect(plan({ nextPermissionMode: null })).toBe(true)
  expect(plan({ nextPermissionMode: '-a' })).toBe(false)
  expectMax((message) => plan({ message }), 2000)
})
test('bounds the answers of a question response', () => {
  const answers = (value: Record<string, string>) =>
    RequestResponse.safeParse({ ...questionResponse, answers: value }).success
  expect(answers({})).toBe(true)
  expectMax((key) => answers({ [key]: 'a' }), 1000)
  expectMax((value) => answers({ q: value }), 4000)
  expect(RequestResponse.safeParse({ ...questionResponse, answers: { q: 1 } }).success).toBe(false)
  expect(RequestResponse.safeParse({ ...questionResponse, dismissed: undefined }).success).toBe(
    false,
  )
})
test.each(items)('validates a $kind item', (item) => expect(AgentItem.parse(item)).toEqual(item))
test('rejects an item of an unknown kind', () => {
  expect(AgentItem.safeParse({ ...items[1], kind: 'other' }).success).toBe(false)
  expect(AgentItem.safeParse({ ...items[1], kind: undefined }).success).toBe(false)
  expect(AgentItem.safeParse({ ...items[1], kind: 'user_message' }).success).toBe(false)
  expect(AgentItem.safeParse({ ...items[1], kind: 'tool_call' }).success).toBe(false)
})
test('rejects an item with a malformed common field', () => {
  for (const item of items) {
    const rejects = (patch: object) =>
      expect(AgentItem.safeParse({ ...item, ...patch }).success).toBe(false)
    rejects({ sessionId: 'x' })
    rejects({ turnId: 'x' })
    rejects({ seq: -1 })
    rejects({ seq: 1.5 })
    rejects({ createdAt: 'yesterday' })
    rejects({ parentToolCallItemId: 'x' })
    rejects({ parentToolCallItemId: undefined })
    if (item.kind !== 'user_message') rejects({ id: 'x' })
  }
  const loose = AgentItem.parse({ ...items[1], turnId: null, parentToolCallItemId: itemId })
  expect(loose.turnId).toBeNull()
})
test('gives a user message the id of its message', () => {
  for (const patch of [{ messageId: itemId }, { id: itemId }]) {
    const result = AgentItem.safeParse({ ...userMessage, ...patch })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual(['id'])
  }
})
test('bounds the text of a user message', () => {
  const accepts = (value: string) => AgentItem.safeParse({ ...userMessage, text: value }).success
  expectMax(accepts, 100_000)
  expect(accepts('')).toBe(false)
})
test('keeps the spaces around the text of a message', () => {
  const padded = '  Hello  '
  expect(AgentItem.parse({ ...userMessage, text: padded })).toHaveProperty('text', padded)
  const sent = sendAgentMessage.params.parse({
    commandId,
    input: { sessionId, messageId, text: padded, mode: 'turn' },
  })
  expect(sent.input.text).toBe(padded)
  expect(input(sendAgentMessage, { sessionId, messageId, text: '   ', mode: 'turn' }).success).toBe(
    true,
  )
})
test('validates how a user message was delivered', () => {
  const accepts = (patch: object) => AgentItem.safeParse({ ...userMessage, ...patch }).success
  for (const mode of SendMode.options) expect(accepts({ mode })).toBe(true)
  for (const delivery of MessageDelivery.options) expect(accepts({ delivery })).toBe(true)
  expect(accepts({ mode: 'now' })).toBe(false)
  expect(accepts({ delivery: 'lost' })).toBe(false)
  expectMax((deliveryReason) => accepts({ deliveryReason }), 200)
  expect(accepts({ queueOrder: null })).toBe(true)
  expect(accepts({ queueOrder: -1 })).toBe(true)
  expect(accepts({ queueOrder: 1.5 })).toBe(false)
  expect(accepts({ queueOrder: undefined })).toBe(false)
  expect(accepts({ messageId: 'x', id: 'x' })).toBe(false)
})
test.each(['assistant_text', 'thinking'] as const)('bounds the text of a %s item', (kind) => {
  const accepts = (value: string) => AgentItem.safeParse({ ...base, kind, text: value }).success
  expectMax(accepts, 200_000)
  expect(accepts('')).toBe(true)
})
test('validates a tool call', () => {
  const accepts = (patch: object) => AgentItem.safeParse({ ...toolCall, ...patch }).success
  expectMax((name) => accepts({ name }), 120)
  expectMax((title) => accepts({ title }), 300)
  expectMax((input) => accepts({ input }), 16_384)
  expectMax((output) => accepts({ output }), 16_384)
  for (const status of ['running', 'ok', 'error', 'denied', 'cancelled'])
    expect(accepts({ status })).toBe(true)
  expect(accepts({ status: 'done' })).toBe(false)
  expect(accepts({ truncated: undefined })).toBe(false)
  expect(accepts({ completedAt: timestamp })).toBe(true)
  expect(accepts({ completedAt: 'later' })).toBe(false)
})
test('validates a request item', () => {
  const accepts = (patch: object) => AgentItem.safeParse({ ...requestItem, ...patch }).success
  for (const status of ['pending', 'answered', 'resolved', 'expired', 'cancelled'])
    expect(accepts({ status })).toBe(true)
  expect(accepts({ status: 'open' })).toBe(false)
  expect(accepts({ requestId: 'x' })).toBe(false)
  expect(accepts({ body: { ...planBody, type: 'other' } })).toBe(false)
  expect(accepts({ response: approvalResponse })).toBe(true)
  expect(accepts({ response: { ...approvalResponse, type: 'other' } })).toBe(false)
})
test('validates a notice', () => {
  const accepts = (patch: object) => AgentItem.safeParse({ ...notice, ...patch }).success
  for (const level of ['info', 'warning', 'error']) expect(accepts({ level })).toBe(true)
  expect(accepts({ level: 'debug' })).toBe(false)
  expectMax((code) => accepts({ code }), 64)
  expectMax((message) => accepts({ message }), 1000)
  expect(accepts({ data: { attempt: 2, delays: [1, 2], ok: true } })).toBe(true)
  expect(accepts({ data: undefined })).toBe(false)
  expect(accepts({ data: () => 1 })).toBe(false)
})
test('validates the end of a turn', () => {
  const accepts = (patch: object) => AgentItem.safeParse({ ...turnEnd, ...patch }).success
  for (const outcome of TurnOutcome.options) expect(accepts({ outcome })).toBe(true)
  expect(accepts({ outcome: 'cancelled' })).toBe(false)
  expect(accepts({ durationMs: null, usage: null, costUsd: null })).toBe(true)
  expect(accepts({ durationMs: 1.5 })).toBe(false)
  expect(accepts({ durationMs: -1 })).toBe(false)
  expect(accepts({ usage: { ...usage, inputTokens: -1 } })).toBe(false)
  expect(accepts({ costUsd: -0.01 })).toBe(false)
  const error = (patch: object) =>
    accepts({ error: { code: 'failed', message: 'Failed.', ...patch } })
  expect(error({})).toBe(true)
  expectMax((code) => error({ code }), 64)
  expectMax((message) => error({ message }), 1000)
})
test('validates a request summary', () => {
  expect(AgentRequest.parse(request)).toEqual(request)
  const accepts = (patch: object) => AgentRequest.safeParse({ ...request, ...patch }).success
  for (const type of ['approval', 'question', 'plan']) expect(accepts({ type })).toBe(true)
  expect(accepts({ type: 'other' })).toBe(false)
  expectMax((summary) => accepts({ summary }), 300)
  expect(accepts({ openedAt: 'now' })).toBe(false)
  expect(accepts({ projectId: 'x' })).toBe(false)
  expect(accepts({ itemId: 'x' })).toBe(false)
})
test('names the collections', () => {
  expect(AGENT_SESSIONS_COLLECTION).toBe('agent_sessions')
  expect(AGENT_ITEMS_COLLECTION).toBe('agent_items')
  expect(AGENT_REQUESTS_COLLECTION).toBe('agent_requests')
})
test('lists sessions and requests as read-only collection topics', () => {
  const describe = (topic: { name: string; scope: string; collection: string }) => [
    topic.name,
    topic.scope,
    topic.collection,
  ]
  expect(describe(agentSessionsTopic)).toEqual(['agent.sessions', 'read', 'agent_sessions'])
  expect(describe(agentRequestsTopic)).toEqual(['agent.requests', 'read', 'agent_requests'])
  expect(agentSessionsTopic.snapshot.parse({ items: [session] })).toEqual({ items: [session] })
  expect(
    agentSessionsTopic.snapshot.safeParse({ items: [{ ...session, status: 'x' }] }).success,
  ).toBe(false)
  const delta = { upsert: [request], remove: [requestId] }
  expect(agentRequestsTopic.delta.parse(delta)).toEqual(delta)
})
test('subscribes to the transcript of one session', () => {
  expect(agentTranscriptTopic.name).toBe('agent.transcript')
  expect(agentTranscriptTopic.scope).toBe('read')
  expect(agentTranscriptTopic.collection).toBe(AGENT_ITEMS_COLLECTION)
  expect(agentTranscriptTopic.params.parse({ sessionId })).toEqual({ sessionId })
  expect(agentTranscriptTopic.params.safeParse({ sessionId, extra: 1 }).success).toBe(false)
  expect(agentTranscriptTopic.params.safeParse({ sessionId: 'x' }).success).toBe(false)
  expect(agentTranscriptTopic.params.safeParse({}).success).toBe(false)
})
test('pages the transcript and matches items by session', () => {
  expect(agentTranscriptTopic.snapshot.parse({ items, hasMore: true }).hasMore).toBe(true)
  expect(agentTranscriptTopic.snapshot.safeParse({ items }).success).toBe(false)
  const delta = { upsert: [turnEnd], remove: [itemId] }
  expect(agentTranscriptTopic.delta.parse(delta).remove).toEqual([itemId])
  expect(agentTranscriptTopic.match({ sessionId }, toolCall)).toBe(true)
  expect(agentTranscriptTopic.match({ sessionId }, { ...toolCall, sessionId: projectId })).toBe(
    false,
  )
})
const input = <I>(command: { params: z.ZodType<{ input: I }> }, value: unknown) =>
  command.params.safeParse({ commandId, input: value })
test.each([
  [createAgentSession, 'agent.session.create'],
  [renameAgentSession, 'agent.session.rename'],
  [deleteAgentSession, 'agent.session.delete'],
  [stopAgentSession, 'agent.session.stop'],
  [configureAgentSession, 'agent.session.configure'],
  [sendAgentMessage, 'agent.message.send'],
  [cancelAgentMessage, 'agent.message.cancel'],
  [interruptAgentTurn, 'agent.turn.interrupt'],
  [retryAgentTurn, 'agent.turn.retry'],
  [resumeAgentQueue, 'agent.queue.resume'],
  [answerAgentRequest, 'agent.request.answer'],
] as const)('declares the %# command', (command, name) => {
  expect(command.name).toBe(name)
  expect(command.scope).toBe('write')
  expect(command.kind).toBe('method')
})
test('requires a command id for every command', () =>
  expect(deleteAgentSession.params.safeParse({ input: { sessionId } }).success).toBe(false))
test('creates a session', () => {
  const create = (patch: object) =>
    input(createAgentSession, { projectId, provider: 'claude', ...patch }).success
  expect(create({})).toBe(true)
  expect(create({ title: null, model: null, effort: null, permissionMode: 'plan' })).toBe(true)
  expect(create({ title: 'Fix', model: 'sonnet', effort: 'max' })).toBe(true)
  expect(create({ permissionMode: null })).toBe(false)
  expect(create({ provider: 'Claude' })).toBe(false)
  expect(create({ projectId: 'x' })).toBe(false)
  expect(create({ effort: 'ultra' })).toBe(false)
  expect(create({ permissionMode: '1a' })).toBe(false)
  expect(create({ title: '' })).toBe(false)
  expectMax((title) => create({ title }), 120)
  expectMax((model) => create({ model }), 120)
  expect(input(createAgentSession, { provider: 'claude' }).success).toBe(false)
  expect(input(createAgentSession, { projectId }).success).toBe(false)
  const result = { position: 1, sessionId }
  expect(createAgentSession.result.parse(result)).toEqual(result)
  expect(createAgentSession.result.safeParse({ position: 1 }).success).toBe(false)
})
test('renames a session', () => {
  expect(input(renameAgentSession, { sessionId, title: 'Name' }).success).toBe(true)
  expect(input(renameAgentSession, { sessionId, title: null }).success).toBe(true)
  expect(input(renameAgentSession, { sessionId }).success).toBe(false)
  expect(input(renameAgentSession, { sessionId, title: '  ' }).success).toBe(false)
  expectMax((title) => input(renameAgentSession, { sessionId, title }).success, 120)
  const trimmed = renameAgentSession.params.parse({
    commandId,
    input: { sessionId, title: '  Name ' },
  })
  expect(trimmed.input.title).toBe('Name')
})
test.each([
  ['agent.session.delete', deleteAgentSession],
  ['agent.session.stop', stopAgentSession],
  ['agent.turn.interrupt', interruptAgentTurn],
  ['agent.queue.resume', resumeAgentQueue],
])('addresses only a session for %s', (_name, command) => {
  expect(input(command, { sessionId }).success).toBe(true)
  expect(input(command, { sessionId: 'x' }).success).toBe(false)
  expect(input(command, {}).success).toBe(false)
  const parsed = command.params.parse({ commandId, input: { sessionId, extra: 1 } })
  expect(parsed.input).toEqual({ sessionId })
})
test('configures a session', () => {
  const configure = (patch: object) => input(configureAgentSession, { sessionId, ...patch }).success
  expect(configure({})).toBe(true)
  expect(configure({ model: null, effort: null, permissionMode: 'acceptEdits' })).toBe(true)
  expect(configure({ model: 'opus', effort: 'low' })).toBe(true)
  expect(configure({ effort: 'ultra' })).toBe(false)
  expect(configure({ permissionMode: null })).toBe(false)
  expect(configure({ permissionMode: 'a b' })).toBe(false)
  expectMax((model) => configure({ model }), 120)
  expect(input(configureAgentSession, {}).success).toBe(false)
})
test('sends a message', () => {
  const send = (patch: object) =>
    input(sendAgentMessage, { sessionId, messageId, text: 'Hi', mode: 'queue', ...patch }).success
  expect(send({})).toBe(true)
  for (const mode of SendMode.options) expect(send({ mode })).toBe(true)
  expect(send({ mode: 'now' })).toBe(false)
  expect(send({ mode: undefined })).toBe(false)
  expect(send({ messageId: 'x' })).toBe(false)
  expect(send({ text: '' })).toBe(false)
  expectMax((value) => send({ text: value }), 100_000)
  const result = { position: 2, messageId, delivery: 'queued' }
  expect(sendAgentMessage.result.parse(result)).toEqual(result)
  expect(sendAgentMessage.result.safeParse({ ...result, delivery: 'lost' }).success).toBe(false)
  expect(sendAgentMessage.result.safeParse({ position: 2, messageId }).success).toBe(false)
})
test('cancels a message', () => {
  expect(input(cancelAgentMessage, { sessionId, messageId }).success).toBe(true)
  expect(input(cancelAgentMessage, { sessionId, messageId: 'x' }).success).toBe(false)
  expect(input(cancelAgentMessage, { sessionId }).success).toBe(false)
})
test('retries a turn', () => {
  expect(input(retryAgentTurn, { sessionId, turnId }).success).toBe(true)
  expect(input(retryAgentTurn, { sessionId, turnId: 'x' }).success).toBe(false)
  expect(input(retryAgentTurn, { sessionId }).success).toBe(false)
  const result = { position: 0, messageId }
  expect(retryAgentTurn.result.parse(result)).toEqual(result)
  expect(retryAgentTurn.result.safeParse({ position: 0 }).success).toBe(false)
})
test('answers a request', () => {
  const answer = (patch: object) =>
    input(answerAgentRequest, { sessionId, requestId, response: approvalResponse, ...patch })
      .success
  expect(answer({})).toBe(true)
  expect(answer({ response: questionResponse })).toBe(true)
  expect(answer({ response: { ...planResponse, type: 'other' } })).toBe(false)
  expect(answer({ response: { type: 'approval', decision: 'approve' } })).toBe(false)
  expect(answer({ requestId: 'x' })).toBe(false)
  expect(answer({ response: undefined })).toBe(false)
})
test('reads the history of a session before a position', () => {
  expect(listAgentHistory.kind).toBe('method')
  expect([listAgentHistory.name, listAgentHistory.scope]).toEqual(['agent.history', 'read'])
  const accepts = (patch: object) =>
    listAgentHistory.params.safeParse({ sessionId, beforeSeq: 10, limit: 200, ...patch }).success
  expect(accepts({})).toBe(true)
  expect(accepts({ limit: 1, beforeSeq: 0 })).toBe(true)
  expect(accepts({ limit: 0 })).toBe(false)
  expect(accepts({ limit: 201 })).toBe(false)
  expect(accepts({ limit: 1.5 })).toBe(false)
  expect(accepts({ beforeSeq: -1 })).toBe(false)
  expect(accepts({ beforeSeq: 1.5 })).toBe(false)
  expect(accepts({ sessionId: 'x' })).toBe(false)
  expect(listAgentHistory.params.safeParse({ sessionId, limit: 5 }).success).toBe(false)
})
test('returns at most one page of history', () => {
  expect(listAgentHistory.result.parse({ items, hasMore: false })).toEqual({
    items,
    hasMore: false,
  })
  const page = (count: number) =>
    listAgentHistory.result.safeParse({
      items: Array.from({ length: count }, () => turnEnd),
      hasMore: true,
    }).success
  expect([page(200), page(201)]).toEqual([true, false])
  expect(listAgentHistory.result.safeParse({ items }).success).toBe(false)
  const unknown = { items: [{ ...turnEnd, kind: 'other' }], hasMore: false }
  expect(listAgentHistory.result.safeParse(unknown).success).toBe(false)
})
test('names the reasons an agent command is rejected', () =>
  expect(AgentRejection.options).toEqual([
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
  ]))
