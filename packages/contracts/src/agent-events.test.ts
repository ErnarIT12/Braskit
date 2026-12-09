import { expect, expectTypeOf, test } from 'vitest'
import type { z } from 'zod'
import { AgentEvents, ProviderEvents } from './agent-events.ts'
import { ProjectEvents } from './projects.ts'
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const sessionId = uuid(1)
const projectId = uuid(2)
const turnId = uuid(3)
const itemId = uuid(4)
const requestId = uuid(5)
const messageId = uuid(6)
const timestamp = '2026-01-01T00:00:00Z'
const text = (length: number) => 'x'.repeat(length)
// Accepts exactly `max` characters and rejects one more.
function expectMax(accepts: (value: string) => boolean, max: number) {
  expect(accepts(text(max))).toBe(true)
  expect(accepts(text(max + 1))).toBe(false)
}
const capabilities = {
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
}
const requested = { model: 'sonnet', effort: 'high', permissionMode: 'default' }
const applied = {
  model: 'sonnet',
  effort: 'high',
  permissionMode: 'default',
  authSource: 'api_key',
  agentVersion: '2.1.337',
}
const usage = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }
const base = {
  id: itemId,
  sessionId,
  turnId,
  seq: 3,
  createdAt: timestamp,
  parentToolCallItemId: null,
}
const userMessage = {
  ...base,
  id: messageId,
  kind: 'user_message',
  messageId,
  text: 'Hello',
  mode: 'turn',
  delivery: 'sending',
  deliveryReason: null,
  queueOrder: null,
}
const assistantText = { ...base, kind: 'assistant_text', text: 'Hi' }
const thinking = { ...base, kind: 'thinking', text: 'Hmm' }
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
}
const notice = {
  ...base,
  kind: 'notice',
  level: 'info',
  code: 'api_retry',
  message: 'Retrying.',
  data: { delayMs: 500 },
}
const turnEndOnly = {
  ...base,
  kind: 'turn_end',
  outcome: 'success',
  durationMs: 1,
  usage: null,
  costUsd: null,
  error: null,
}
const approvalBody = {
  type: 'approval',
  toolName: 'Bash',
  toolCallItemId: itemId,
  title: null,
  description: null,
  input: '{}',
  reason: null,
  blockedPath: null,
  canAllowForSession: true,
  defaultDeny: false,
}
const planBody = { type: 'plan', plan: '1. Do it', suggestedModes: ['acceptEdits'] }
const approvalResponse = {
  type: 'approval',
  decision: 'allow_once',
  message: null,
  interrupt: false,
}
const providerStatus = {
  installed: true,
  version: '2.1.337',
  executablePath: '/usr/local/bin/claude',
  auth: 'api_key',
  problems: [],
  checkedAt: timestamp,
}
const quota = {
  status: 'warning',
  window: 'five_hour',
  utilization: 0.8,
  resetsAt: timestamp,
  observedAt: timestamp,
}
const session = { sessionId }
const events = { ...AgentEvents, ...ProviderEvents }
type Row = { data: Record<string, unknown>; nullable?: string[]; optional?: string[] }
const rows: Record<string, Row> = {
  'agent.session_created': {
    data: {
      sessionId,
      projectId,
      provider: 'claude',
      capabilities,
      cwd: '/projects/app',
      title: null,
      requested,
    },
    nullable: ['title'],
  },
  'agent.session_renamed': { data: { ...session, title: 'Name' }, nullable: ['title'] },
  'agent.session_deleted': { data: session },
  'agent.session_configured': { data: { ...session, requested } },
  'agent.session_ready': { data: { ...session, providerSessionId: 'provider-session', applied } },
  'agent.config_applied': { data: { ...session, applied: { model: 'opus' } } },
  'agent.session_failed': {
    data: { ...session, code: 'crashed', message: 'It crashed.', retryable: true },
  },
  'agent.stop_requested': { data: session },
  'agent.session_stopped': { data: { ...session, reason: 'user' } },
  'agent.session_recovered': { data: session },
  'agent.message_submitted': { data: { ...session, item: userMessage } },
  'agent.message_delivery': {
    data: { ...session, messageId, delivery: 'sending', reason: null, turnId },
    nullable: ['reason'],
    optional: ['turnId'],
  },
  'agent.queue_paused': { data: session },
  'agent.queue_resumed': { data: session },
  'agent.turn_started': { data: { ...session, turnId } },
  'agent.turn_stalled': { data: { ...session, turnId, phase: 'streaming', silentForMs: 120_000 } },
  'agent.turn_unstalled': { data: { ...session, turnId } },
  'agent.interrupt_requested': { data: { ...session, turnId } },
  'agent.turn_completed': {
    data: {
      ...session,
      turnId,
      itemId,
      seq: 4,
      outcome: 'success',
      durationMs: 1200,
      usage,
      totalCostUsd: 0.5,
      error: null,
    },
    nullable: ['durationMs', 'usage', 'totalCostUsd', 'error'],
  },
  'agent.item_added': { data: { ...session, item: assistantText } },
  'agent.tool_completed': {
    data: { ...session, itemId, status: 'ok', output: 'done', truncated: false },
    nullable: ['output'],
  },
  'agent.request_opened': {
    data: { ...session, requestId, itemId, seq: 5, turnId, body: approvalBody },
    nullable: ['turnId'],
  },
  'agent.request_answered': { data: { ...session, requestId, response: approvalResponse } },
  'agent.request_closed': { data: { ...session, requestId, status: 'resolved' } },
  'provider.registered': { data: { providerId: 'claude', capabilities } },
  'provider.configured': {
    data: { providerId: 'claude', executablePath: '/usr/local/bin/claude' },
    nullable: ['executablePath'],
  },
  'provider.auth_mode_set': { data: { providerId: 'claude', authMode: 'api_key' } },
  'provider.probe_requested': { data: { providerId: 'claude' } },
  'provider.status_observed': { data: { providerId: 'claude', status: providerStatus } },
  'provider.quota_observed': { data: { providerId: 'claude', signal: quota } },
}
const names = Object.keys(events)
const schemaOf = (name: string): z.ZodType =>
  (events as Record<string, { data: z.ZodType }>)[name]!.data
const accepts = (name: string, data: unknown) => schemaOf(name).safeParse(data).success
const dataOf = (name: string) => rows[name]!.data
const withField = (name: string, patch: Record<string, unknown>) => ({ ...dataOf(name), ...patch })
test('lists every agent and provider event of the journal', () =>
  expect(names).toEqual(Object.keys(rows)))
test('names the agent events of a session stream', () =>
  expect(Object.keys(AgentEvents)).toEqual([
    'agent.session_created',
    'agent.session_renamed',
    'agent.session_deleted',
    'agent.session_configured',
    'agent.session_ready',
    'agent.config_applied',
    'agent.session_failed',
    'agent.stop_requested',
    'agent.session_stopped',
    'agent.session_recovered',
    'agent.message_submitted',
    'agent.message_delivery',
    'agent.queue_paused',
    'agent.queue_resumed',
    'agent.turn_started',
    'agent.turn_stalled',
    'agent.turn_unstalled',
    'agent.interrupt_requested',
    'agent.turn_completed',
    'agent.item_added',
    'agent.tool_completed',
    'agent.request_opened',
    'agent.request_answered',
    'agent.request_closed',
  ]))
test('names the provider events', () =>
  expect(Object.keys(ProviderEvents)).toEqual([
    'provider.registered',
    'provider.configured',
    'provider.auth_mode_set',
    'provider.probe_requested',
    'provider.status_observed',
    'provider.quota_observed',
  ]))
test('gives every event version 1', () => {
  for (const [name, definition] of Object.entries(events)) {
    expect(definition.version, name).toBe(1)
    expect(definition.data, name).toBeDefined()
  }
})
test('keeps the event names unique across every event set of the journal', () => {
  const all = [
    ...Object.keys(AgentEvents),
    ...Object.keys(ProviderEvents),
    ...Object.keys(ProjectEvents),
  ]
  expect(new Set(all).size).toBe(all.length)
  for (const name of names) expect(name).toMatch(/^(agent|provider)\.[a-z]+(_[a-z]+)*$/)
})
test('has the events a stop and a probe need', () => {
  expect(names).toContain('agent.stop_requested')
  expect(names).toContain('provider.probe_requested')
})
test.each(names)('validates the data of %s', (name) =>
  expect(schemaOf(name).parse(dataOf(name))).toEqual(dataOf(name)),
)
test.each(names)('rejects an unknown field in %s', (name) =>
  expect(accepts(name, withField(name, { extra: 1 }))).toBe(false),
)
test.each(names)('rejects missing data for %s', (name) => {
  expect(accepts(name, {})).toBe(false)
  expect(accepts(name, null)).toBe(false)
  expect(accepts(name, [])).toBe(false)
})
test('requires every field except the optional ones', () => {
  for (const name of names) {
    const optional = rows[name]!.optional ?? []
    for (const key of Object.keys(dataOf(name))) {
      const { [key]: _removed, ...rest } = dataOf(name)
      expect(accepts(name, rest), `${name} without ${key}`).toBe(optional.includes(key))
    }
  }
})
test('checks the type of every field', () => {
  for (const name of names)
    for (const key of Object.keys(dataOf(name)))
      expect(accepts(name, withField(name, { [key]: () => 1 })), `${name}.${key}`).toBe(false)
})
test('accepts null only where a field is nullable', () => {
  for (const name of names) {
    const nullable = rows[name]!.nullable ?? []
    for (const key of Object.keys(dataOf(name)))
      expect(accepts(name, withField(name, { [key]: null })), `${name}.${key}`).toBe(
        nullable.includes(key),
      )
  }
})
test('rejects an identifier that is not a uuid', () => {
  for (const name of names)
    for (const key of ['sessionId', 'projectId', 'turnId', 'itemId', 'requestId', 'messageId'])
      if (key in dataOf(name))
        expect(accepts(name, withField(name, { [key]: 'not-a-uuid' })), `${name}.${key}`).toBe(
          false,
        )
})
test('accepts a message delivery without a turn', () => {
  const { turnId: _turn, ...rest } = dataOf('agent.message_delivery')
  expect(accepts('agent.message_delivery', rest)).toBe(true)
})
test('rejects a provider id that is not valid', () => {
  for (const name of names)
    if ('providerId' in dataOf(name))
      for (const providerId of ['Claude', 'acp:', 'x/claude', ' claude'])
        expect(accepts(name, withField(name, { providerId })), `${name} ${providerId}`).toBe(false)
  expect(accepts('provider.probe_requested', { providerId: 'acp:gemini' })).toBe(true)
})
test('creates a session with its request and capabilities', () => {
  const create = (patch: Record<string, unknown>) =>
    accepts('agent.session_created', withField('agent.session_created', patch))
  expect(create({ title: '  Name ' })).toBe(true)
  expect(
    schemaOf('agent.session_created').parse(
      withField('agent.session_created', { title: '  Name ' }),
    ),
  ).toHaveProperty('title', 'Name')
  expect(create({ title: '' })).toBe(false)
  expectMax((title) => create({ title }), 120)
  expectMax((cwd) => create({ cwd }), 4096)
  expect(create({ cwd: '' })).toBe(false)
  expect(create({ provider: 'Claude' })).toBe(false)
  expect(create({ capabilities: { ...capabilities, permissionModes: [] } })).toBe(false)
  expect(create({ requested: { ...requested, permissionMode: null } })).toBe(false)
  expect(create({ requested: { ...requested, effort: 'ultra' } })).toBe(false)
  expect(create({ requested: { model: null, effort: null, permissionMode: 'plan' } })).toBe(true)
})
test('renames a session with a trimmed title', () => {
  const rename = (title: unknown) =>
    accepts('agent.session_renamed', withField('agent.session_renamed', { title }))
  expect(rename('   ')).toBe(false)
  expect(rename('')).toBe(false)
  expectMax(rename as (value: string) => boolean, 120)
})
test('stores the requested configuration as a whole', () => {
  const configure = (value: unknown) =>
    accepts('agent.session_configured', withField('agent.session_configured', { requested: value }))
  expect(configure({ model: null, effort: null, permissionMode: 'plan' })).toBe(true)
  expect(configure({ model: 'sonnet', effort: 'high' })).toBe(false)
  expect(configure({ ...requested, permissionMode: null })).toBe(false)
  expect(configure({ ...requested, effort: 'ultra' })).toBe(false)
})
test('reports what the provider applied', () => {
  const ready = (patch: Record<string, unknown>) =>
    accepts('agent.session_ready', withField('agent.session_ready', patch))
  expect(ready({ providerSessionId: '' })).toBe(false)
  expect(ready({ providerSessionId: 'x' })).toBe(true)
  expectMax((providerSessionId) => ready({ providerSessionId }), 200)
  expect(ready({ applied: { ...applied, authSource: 'token' } })).toBe(false)
  expect(ready({ applied: { ...applied, agentVersion: null } })).toBe(true)
  const partial = (value: unknown) =>
    accepts('agent.config_applied', withField('agent.config_applied', { applied: value }))
  expect(partial({})).toBe(true)
  expect(partial({ permissionMode: 'plan', effort: null })).toBe(true)
  expect(partial({ effort: 'ultra' })).toBe(false)
  expect(partial({ authSource: 'token' })).toBe(false)
})
test('bounds a session failure', () => {
  const fail = (patch: Record<string, unknown>) =>
    accepts('agent.session_failed', withField('agent.session_failed', patch))
  expectMax((code) => fail({ code }), 64)
  expectMax((message) => fail({ message }), 1000)
  expect(fail({ retryable: 'yes' })).toBe(false)
  expect(fail({ message: null })).toBe(false)
})
test('names why a session stopped', () => {
  const stop = (reason: unknown) =>
    accepts('agent.session_stopped', withField('agent.session_stopped', { reason }))
  for (const reason of ['user', 'shutdown', 'idle', 'replaced']) expect(stop(reason)).toBe(true)
  for (const reason of ['crashed', 'exited', '', null]) expect(stop(reason)).toBe(false)
})
test('submits only a user message with the id of its message', () => {
  const submit = (item: unknown) =>
    accepts('agent.message_submitted', withField('agent.message_submitted', { item }))
  expect(submit(userMessage)).toBe(true)
  expect(submit({ ...userMessage, queueOrder: -1, delivery: 'queued', mode: 'break' })).toBe(true)
  for (const other of [assistantText, thinking, toolCall, notice, turnEndOnly])
    expect(submit(other), other.kind).toBe(false)
  expect(submit({ ...userMessage, id: itemId })).toBe(false)
  expect(submit({ ...userMessage, text: '' })).toBe(false)
  expect(submit({ ...userMessage, seq: -1 })).toBe(false)
  expect(submit({ ...userMessage, seq: 1.5 })).toBe(false)
})
test('adds only the items the provider produces', () => {
  const add = (item: unknown) =>
    accepts('agent.item_added', withField('agent.item_added', { item }))
  for (const item of [assistantText, thinking, toolCall, notice])
    expect(add(item), item.kind).toBe(true)
  expect(add(userMessage)).toBe(false)
  expect(add(turnEndOnly)).toBe(false)
  expect(
    add({
      ...base,
      kind: 'request',
      requestId,
      body: approvalBody,
      status: 'pending',
      response: null,
    }),
  ).toBe(false)
  expect(add({ ...assistantText, kind: 'other' })).toBe(false)
  expect(add({ ...assistantText, text: text(200_000) })).toBe(true)
  expect(add({ ...assistantText, text: text(200_001) })).toBe(false)
  expect(add({ ...thinking, text: text(200_001) })).toBe(false)
  expect(add({ ...notice, message: text(1001) })).toBe(false)
  expect(add({ ...toolCall, seq: -1 })).toBe(false)
  expect(add({ ...toolCall, createdAt: 'now' })).toBe(false)
})
test('moves a message between delivery states', () => {
  const deliver = (patch: Record<string, unknown>) =>
    accepts('agent.message_delivery', withField('agent.message_delivery', patch))
  for (const delivery of ['sending', 'sent', 'accepted', 'cancelled', 'failed'])
    expect(deliver({ delivery }), delivery).toBe(true)
  for (const delivery of ['queued', 'lost', 'turn', ''])
    expect(deliver({ delivery }), delivery).toBe(false)
  expectMax((reason) => deliver({ reason }), 200)
})
test('bounds a stalled turn', () => {
  const stall = (patch: Record<string, unknown>) =>
    accepts('agent.turn_stalled', withField('agent.turn_stalled', patch))
  expectMax((phase) => stall({ phase }), 32)
  expect(stall({ silentForMs: 0 })).toBe(true)
  expect(stall({ silentForMs: -1 })).toBe(false)
  expect(stall({ silentForMs: 1.5 })).toBe(false)
})
test('records how a turn ended and what it cost', () => {
  const complete = (patch: Record<string, unknown>) =>
    accepts('agent.turn_completed', withField('agent.turn_completed', patch))
  for (const outcome of ['success', 'interrupted', 'failed'])
    expect(complete({ outcome })).toBe(true)
  for (const outcome of ['cancelled', '', null]) expect(complete({ outcome })).toBe(false)
  expect(complete({ seq: 0 })).toBe(true)
  expect(complete({ seq: -1 })).toBe(false)
  expect(complete({ seq: 1.5 })).toBe(false)
  expect(complete({ durationMs: 0 })).toBe(true)
  expect(complete({ durationMs: -1 })).toBe(false)
  expect(complete({ durationMs: 1.5 })).toBe(false)
  expect(complete({ totalCostUsd: 0 })).toBe(true)
  expect(complete({ totalCostUsd: -0.01 })).toBe(false)
  expect(complete({ usage: { ...usage, inputTokens: -1 } })).toBe(false)
  expect(complete({ usage: { ...usage, outputTokens: 1.5 } })).toBe(false)
  expect(complete({ usage: { inputTokens: 1 } })).toBe(false)
  const failed = (patch: Record<string, unknown>) =>
    complete({ outcome: 'failed', error: { code: 'crashed', message: 'It crashed.', ...patch } })
  expect(failed({})).toBe(true)
  expectMax((code) => failed({ code }), 64)
  expectMax((message) => failed({ message }), 1000)
})
test('completes a tool call with one of four results', () => {
  const complete = (patch: Record<string, unknown>) =>
    accepts('agent.tool_completed', withField('agent.tool_completed', patch))
  for (const status of ['ok', 'error', 'denied', 'cancelled'])
    expect(complete({ status }), status).toBe(true)
  for (const status of ['running', 'done', '', null]) expect(complete({ status })).toBe(false)
  expectMax((output) => complete({ output }), 16_384)
  expect(complete({ truncated: 'no' })).toBe(false)
})
test('opens a request with its body', () => {
  const open = (patch: Record<string, unknown>) =>
    accepts('agent.request_opened', withField('agent.request_opened', patch))
  expect(open({ body: planBody })).toBe(true)
  expect(open({ body: { ...planBody, type: 'other' } })).toBe(false)
  expect(open({ body: { ...approvalBody, input: text(16_385) } })).toBe(false)
  expect(open({ seq: 0 })).toBe(true)
  expect(open({ seq: -1 })).toBe(false)
  expect(open({ seq: 1.5 })).toBe(false)
  expect(open({ turnId: null })).toBe(true)
})
test('answers a request with a response of its own type', () => {
  const answer = (response: unknown) =>
    accepts('agent.request_answered', withField('agent.request_answered', { response }))
  expect(answer({ type: 'question', answers: { q: 'a' }, dismissed: false })).toBe(true)
  expect(
    answer({ type: 'plan', decision: 'approve', message: null, nextPermissionMode: null }),
  ).toBe(true)
  expect(answer({ ...approvalResponse, type: 'plan' })).toBe(false)
  expect(answer({ ...approvalResponse, type: 'other' })).toBe(false)
  expect(answer({ ...approvalResponse, decision: 'approve' })).toBe(false)
  expect(answer(null)).toBe(false)
})
test('closes a request as resolved, expired or cancelled', () => {
  const close = (status: unknown) =>
    accepts('agent.request_closed', withField('agent.request_closed', { status }))
  for (const status of ['resolved', 'expired', 'cancelled'])
    expect(close(status), status).toBe(true)
  for (const status of ['pending', 'answered', 'closed', '', null])
    expect(close(status)).toBe(false)
})
test('registers a provider with its capabilities', () => {
  const register = (capabilitiesValue: unknown) =>
    accepts(
      'provider.registered',
      withField('provider.registered', { capabilities: capabilitiesValue }),
    )
  expect(register({ ...capabilities, permissionModes: [] })).toBe(false)
  expect(register({ ...capabilities, steer: 'always' })).toBe(false)
  expect(register({ ...capabilities, steer: null })).toBe(true)
})
test('configures a provider with a non-empty path or none', () => {
  const configure = (executablePath: unknown) =>
    accepts('provider.configured', withField('provider.configured', { executablePath }))
  expect(configure(null)).toBe(true)
  expect(configure('')).toBe(false)
  expect(configure('x')).toBe(true)
  expectMax(configure as (value: string) => boolean, 4096)
})
test('sets an auth mode from the three that exist', () => {
  const set = (authMode: unknown) =>
    accepts('provider.auth_mode_set', withField('provider.auth_mode_set', { authMode }))
  for (const mode of ['auto', 'subscription', 'api_key']) expect(set(mode), mode).toBe(true)
  for (const mode of ['bedrock', 'token', '', null]) expect(set(mode)).toBe(false)
})
test('records the status a probe found', () => {
  const observe = (status: unknown) =>
    accepts('provider.status_observed', withField('provider.status_observed', { status }))
  expect(observe({ ...providerStatus, version: null, executablePath: null })).toBe(true)
  expect(observe(null)).toBe(false)
  expect(observe({ ...providerStatus, checkedAt: 'yesterday' })).toBe(false)
  expect(observe({ ...providerStatus, auth: 'token' })).toBe(false)
  expect(observe({ ...providerStatus, problems: [{ code: 'other', message: 'x' }] })).toBe(false)
  const { installed: _installed, ...rest } = providerStatus
  expect(observe(rest)).toBe(false)
})
test('records a quota signal with the time it was seen', () => {
  const observe = (signal: unknown) =>
    accepts('provider.quota_observed', withField('provider.quota_observed', { signal }))
  expect(observe({ ...quota, window: null, utilization: null, resetsAt: null })).toBe(true)
  expect(observe({ ...quota, utilization: 1.1 })).toBe(false)
  expect(observe({ ...quota, utilization: -0.1 })).toBe(false)
  expect(observe({ ...quota, status: 'blocked' })).toBe(false)
  expect(observe({ ...quota, observedAt: 'now' })).toBe(false)
  expect(observe({ ...quota, resetsAt: 'soon' })).toBe(false)
  const { observedAt: _observed, ...rest } = quota
  expect(observe(rest)).toBe(false)
  expectMax((window) => observe({ ...quota, window }), 40)
})
test('keeps the item of an event in the session of the event', () => {
  for (const [name, item] of [
    ['agent.message_submitted', userMessage],
    ['agent.item_added', assistantText],
    ['agent.item_added', thinking],
    ['agent.item_added', toolCall],
    ['agent.item_added', notice],
  ] as const) {
    const elsewhere = [
      { sessionId: uuid(7), item },
      { sessionId, item: { ...item, sessionId: uuid(7) } },
    ]
    for (const data of elsewhere) {
      const result = schemaOf(name).safeParse(data)
      expect(result.success, `${name} ${item.kind}`).toBe(false)
      expect(result.error?.issues[0]?.path).toEqual(['item', 'sessionId'])
    }
  }
})
test('types the item of an event by the kinds it takes', () => {
  expectTypeOf<
    z.infer<(typeof AgentEvents)['agent.message_submitted']['data']>['item']['kind']
  >().toEqualTypeOf<'user_message'>()
  expectTypeOf<
    z.infer<(typeof AgentEvents)['agent.item_added']['data']>['item']['kind']
  >().toEqualTypeOf<'assistant_text' | 'thinking' | 'tool_call' | 'notice'>()
})
