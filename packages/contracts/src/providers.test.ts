import { expect, test } from 'vitest'
import {
  AuthMode,
  AuthSource,
  Capabilities,
  EffortLevel,
  ModelInfo,
  PermissionModeId,
  PROVIDERS_COLLECTION,
  ProviderEntry,
  ProviderId,
  ProviderRejection,
  ProviderStatus,
  QuotaSignal,
  configureProvider,
  listProviderModels,
  providersTopic,
  refreshProvider,
  setProviderAuthMode,
} from './providers.ts'
const timestamp = '2026-01-01T00:00:00Z'
const commandId = '550e8400-e29b-41d4-a716-446655440000'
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
  permissionModes: [
    { id: 'default', risk: 'supervised' },
    { id: 'acceptEdits', risk: 'edits' },
    { id: 'plan', risk: 'plan' },
  ],
} as const
const status = {
  installed: true,
  version: '2.1.337',
  executablePath: '/usr/local/bin/claude',
  auth: 'api_key',
  problems: [{ code: 'cli_older_than_sdk', message: 'The CLI is older than the SDK.' }],
  checkedAt: timestamp,
} as const
const entry = {
  id: 'claude',
  capabilities,
  status,
  settings: { executablePath: null, authMode: 'auto' },
  quota: null,
  updatedAt: timestamp,
} as const
test.each([
  'claude',
  'codex',
  'openai-review',
  'replay',
  'acp:gemini',
  'terminal:aider',
  `acp:${'a'.repeat(40)}`,
])('accepts provider id %s', (id) => expect(ProviderId.parse(id)).toBe(id))
test.each([
  'Claude',
  'acp:',
  'acp:a/b',
  'acp:A',
  `acp:${'a'.repeat(41)}`,
  'terminal:',
  'claude ',
  ' claude',
  'x/acp:gemini',
  'claude\n',
  'gemini',
  '',
])('rejects provider id %j', (id) => expect(ProviderId.safeParse(id).success).toBe(false))
test('validates effort levels and permission mode ids', () => {
  for (const level of ['low', 'medium', 'high', 'xhigh', 'max'])
    expect(EffortLevel.parse(level)).toBe(level)
  expect(EffortLevel.safeParse('ultra').success).toBe(false)
  for (const id of ['default', 'acceptEdits', 'a', 'a'.repeat(40), 'full-auto', 'read_only'])
    expect(PermissionModeId.parse(id)).toBe(id)
  for (const id of ['', '1a', '-a', 'a'.repeat(41), 'a b', 'a.b'])
    expect(PermissionModeId.safeParse(id).success).toBe(false)
})
test('validates how the provider signs in', () => {
  expect(AuthSource.options).toEqual([
    'unknown',
    'subscription',
    'api_key',
    'bedrock',
    'vertex',
    'foundry',
    'other',
  ])
  expect(AuthMode.options).toEqual(['auto', 'subscription', 'api_key'])
})
test('validates capabilities', () => {
  expect(Capabilities.parse(capabilities)).toEqual(capabilities)
  expect(Capabilities.parse({ ...capabilities, steer: null, usage: null }).steer).toBeNull()
})
test('requires permission modes in capabilities', () => {
  const { permissionModes: _omitted, ...withoutModes } = capabilities
  expect(Capabilities.safeParse(withoutModes).success).toBe(false)
  expect(Capabilities.safeParse({ ...capabilities, permissionModes: [] }).success).toBe(false)
})
test('bounds the permission modes of capabilities', () => {
  const modes = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ id: `mode${index}`, risk: 'supervised' }))
  expect(Capabilities.safeParse({ ...capabilities, permissionModes: modes(12) }).success).toBe(true)
  expect(Capabilities.safeParse({ ...capabilities, permissionModes: modes(13) }).success).toBe(
    false,
  )
  expect(
    Capabilities.safeParse({
      ...capabilities,
      permissionModes: [{ id: 'default', risk: 'dangerous' }],
    }).success,
  ).toBe(false)
})
test('rejects capabilities with an unknown steering or usage kind', () => {
  expect(Capabilities.safeParse({ ...capabilities, steer: 'always' }).success).toBe(false)
  expect(Capabilities.safeParse({ ...capabilities, usage: 'credits' }).success).toBe(false)
  expect(Capabilities.safeParse({ ...capabilities, transcript: 'raw' }).success).toBe(false)
})
test('validates provider status and its problems', () => {
  expect(ProviderStatus.parse(status)).toEqual(status)
  expect(ProviderStatus.parse({ ...status, version: null, executablePath: null }).installed).toBe(
    true,
  )
  expect(
    ProviderStatus.safeParse({ ...status, problems: [{ code: 'other', message: 'x' }] }).success,
  ).toBe(false)
  const problem = { code: 'not_installed', message: 'x' }
  expect(
    ProviderStatus.safeParse({ ...status, problems: Array.from({ length: 10 }, () => problem) })
      .success,
  ).toBe(true)
  expect(
    ProviderStatus.safeParse({ ...status, problems: Array.from({ length: 11 }, () => problem) })
      .success,
  ).toBe(false)
  expect(
    ProviderStatus.safeParse({ ...status, problems: [{ ...problem, message: 'x'.repeat(501) }] })
      .success,
  ).toBe(false)
  expect(ProviderStatus.safeParse({ ...status, version: 'x'.repeat(41) }).success).toBe(false)
  expect(ProviderStatus.safeParse({ ...status, executablePath: 'x'.repeat(4097) }).success).toBe(
    false,
  )
  expect(ProviderStatus.safeParse({ ...status, checkedAt: 'yesterday' }).success).toBe(false)
})
test('validates models', () => {
  const model = {
    id: 'sonnet',
    label: 'Sonnet',
    efforts: ['low', 'high'],
    defaultEffort: 'high',
    contextWindow: 200_000,
    isDefault: true,
  }
  expect(ModelInfo.parse(model)).toEqual(model)
  expect(ModelInfo.parse({ ...model, defaultEffort: null, contextWindow: null }).isDefault).toBe(
    true,
  )
  expect(ModelInfo.safeParse({ ...model, id: '' }).success).toBe(false)
  expect(ModelInfo.safeParse({ ...model, contextWindow: 0 }).success).toBe(false)
  expect(ModelInfo.safeParse({ ...model, contextWindow: 1.5 }).success).toBe(false)
  expect(ModelInfo.safeParse({ ...model, label: '' }).success).toBe(false)
  expect(
    ModelInfo.safeParse({ ...model, id: 'x'.repeat(120), label: 'x'.repeat(120) }).success,
  ).toBe(true)
  expect(ModelInfo.safeParse({ ...model, id: 'x'.repeat(121) }).success).toBe(false)
  expect(ModelInfo.safeParse({ ...model, label: 'x'.repeat(121) }).success).toBe(false)
  expect(
    ModelInfo.safeParse({ ...model, efforts: ['low', 'low', 'low', 'low', 'low', 'low'] }).success,
  ).toBe(false)
})
test('validates quota signals', () => {
  const signal = {
    status: 'warning',
    window: 'five_hour',
    utilization: 0.8,
    resetsAt: timestamp,
    observedAt: timestamp,
  }
  expect(QuotaSignal.parse(signal)).toEqual(signal)
  expect(
    QuotaSignal.parse({ ...signal, window: null, utilization: null, resetsAt: null }).status,
  ).toBe('warning')
  expect(QuotaSignal.safeParse({ ...signal, utilization: 1.1 }).success).toBe(false)
  expect(QuotaSignal.safeParse({ ...signal, utilization: -0.1 }).success).toBe(false)
  expect(QuotaSignal.safeParse({ ...signal, status: 'blocked' }).success).toBe(false)
  expect(QuotaSignal.safeParse({ ...signal, resetsAt: 'soon' }).success).toBe(false)
  expect(QuotaSignal.safeParse({ ...signal, observedAt: 'now' }).success).toBe(false)
  expect(QuotaSignal.safeParse({ ...signal, window: 'x'.repeat(40) }).success).toBe(true)
  expect(QuotaSignal.safeParse({ ...signal, window: 'x'.repeat(41) }).success).toBe(false)
})
test('validates provider entries', () => {
  expect(ProviderEntry.parse(entry)).toEqual(entry)
  expect(ProviderEntry.parse({ ...entry, status: null }).status).toBeNull()
  expect(ProviderEntry.safeParse({ ...entry, id: 'Claude' }).success).toBe(false)
  expect(
    ProviderEntry.safeParse({ ...entry, settings: { executablePath: null, authMode: 'token' } })
      .success,
  ).toBe(false)
})
test('lists providers as a read-only collection topic', () => {
  expect(PROVIDERS_COLLECTION).toBe('providers')
  expect(providersTopic.kind).toBe('topic')
  expect(providersTopic.name).toBe('providers')
  expect(providersTopic.scope).toBe('read')
  expect(providersTopic.collection).toBe('providers')
  expect(providersTopic.snapshot.parse({ items: [entry] })).toEqual({ items: [entry] })
})
test('restricts the executable path to admin sessions', () => {
  expect(configureProvider.name).toBe('provider.configure')
  expect(configureProvider.scope).toBe('admin')
  const input = { providerId: 'claude', executablePath: '/usr/local/bin/claude' }
  expect(configureProvider.params.parse({ commandId, input }).input).toEqual(input)
  expect(
    configureProvider.params.parse({ commandId, input: { ...input, executablePath: null } }).input
      .executablePath,
  ).toBeNull()
  for (const executablePath of ['', 'x'.repeat(4097)])
    expect(
      configureProvider.params.safeParse({ commandId, input: { ...input, executablePath } })
        .success,
    ).toBe(false)
  expect(
    configureProvider.params.safeParse({ commandId, input: { providerId: 'claude' } }).success,
  ).toBe(false)
})
test('lets write sessions change the auth mode but not the executable', () => {
  expect(setProviderAuthMode.name).toBe('provider.set_auth_mode')
  expect(setProviderAuthMode.scope).toBe('write')
  const input = { providerId: 'claude', authMode: 'api_key' }
  expect(setProviderAuthMode.params.parse({ commandId, input }).input).toEqual(input)
  expect(
    setProviderAuthMode.params.parse({
      commandId,
      input: { ...input, executablePath: '/usr/local/bin/claude' },
    }).input,
  ).toEqual({ providerId: 'claude', authMode: 'api_key' })
  expect(
    setProviderAuthMode.params.safeParse({ commandId, input: { ...input, authMode: 'other' } })
      .success,
  ).toBe(false)
})
test('refreshes a provider by id', () => {
  expect(refreshProvider.name).toBe('provider.refresh')
  expect(refreshProvider.scope).toBe('write')
  expect(
    refreshProvider.params.parse({ commandId, input: { providerId: 'claude' } }).input,
  ).toEqual({
    providerId: 'claude',
  })
  expect(refreshProvider.params.safeParse({ commandId, input: { providerId: 'x' } }).success).toBe(
    false,
  )
})
test('lists the models of a provider', () => {
  const model = {
    id: 'sonnet',
    label: 'Sonnet',
    efforts: [],
    defaultEffort: null,
    contextWindow: null,
    isDefault: false,
  }
  expect(listProviderModels.kind).toBe('method')
  expect(listProviderModels.name).toBe('provider.models')
  expect(listProviderModels.scope).toBe('read')
  expect(listProviderModels.params.parse({ providerId: 'claude' })).toEqual({
    providerId: 'claude',
  })
  expect(listProviderModels.params.safeParse({ providerId: 'nope' }).success).toBe(false)
  expect(listProviderModels.result.parse({ models: [model] })).toEqual({ models: [model] })
  expect(
    listProviderModels.result.safeParse({ models: Array.from({ length: 100 }, () => model) })
      .success,
  ).toBe(true)
  expect(
    listProviderModels.result.safeParse({ models: Array.from({ length: 101 }, () => model) })
      .success,
  ).toBe(false)
})
test('names the reasons a provider change is rejected', () =>
  expect(ProviderRejection.options).toEqual(['provider_unknown', 'executable_invalid']))
