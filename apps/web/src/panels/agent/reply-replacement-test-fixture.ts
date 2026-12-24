import { AgentItem, AgentSession } from '@braskit/contracts'

export const alpha = '00000000-0000-4000-8000-000000000001'
export const beta = '00000000-0000-4000-8000-000000000002'
export const sessionId = '00000000-0000-4000-8000-000000000003'
export const now = '2026-12-09T10:00:00.000Z'
export const replacement = 'new <b> 😀'
export const replyText = 'before\r\n' + replacement + '\r\nafter'

export function fixtureId(n: number): string {
  return '10000000-0000-4000-8000-' + String(n).padStart(12, '0')
}

export function reviewSession(patch: Partial<AgentSession> = {}): AgentSession {
  return AgentSession.parse({
    id: sessionId,
    projectId: alpha,
    title: null,
    preview: null,
    provider: 'openai-review',
    accountId: null,
    cwd: 'synthetic-project',
    capabilities: {
      transcript: 'structured',
      resume: false,
      fork: false,
      rollback: false,
      steer: null,
      interrupt: false,
      approvals: false,
      questions: false,
      planMode: false,
      images: false,
      subagents: false,
      usage: null,
      rateLimitSignals: false,
      modelSwitch: false,
      effortSwitch: false,
      permissionModes: [{ id: 'read-only', risk: 'supervised' }],
    },
    requested: { model: null, effort: null, permissionMode: 'read-only' },
    applied: null,
    providerSessionId: null,
    status: 'idle',
    activeTurnId: null,
    activeTurnStartedAt: null,
    stalled: null,
    queue: { count: 0, paused: false },
    pendingRequests: 0,
    nextSeq: 4,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: null,
      turns: 1,
    },
    lastError: null,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    ...patch,
  })
}

export function reviewRows(seq = 1, text = replyText): readonly AgentItem[] {
  const common = {
    sessionId,
    turnId: fixtureId(seq + 500),
    createdAt: now,
    parentToolCallItemId: null,
  }
  return [
    AgentItem.parse({
      ...common,
      id: fixtureId(seq),
      seq,
      kind: 'user_message',
      messageId: fixtureId(seq),
      text: 'Review this synthetic example.',
      mode: 'turn',
      delivery: 'accepted',
      deliveryReason: null,
      queueOrder: null,
    }),
    AgentItem.parse({
      ...common,
      id: fixtureId(seq + 1),
      seq: seq + 1,
      kind: 'assistant_text',
      text,
    }),
    AgentItem.parse({
      ...common,
      id: fixtureId(seq + 2),
      seq: seq + 2,
      kind: 'turn_end',
      outcome: 'success',
      durationMs: null,
      usage: null,
      costUsd: null,
      error: null,
    }),
  ]
}
