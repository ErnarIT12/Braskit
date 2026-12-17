import { z } from 'zod'
import { defineCollectionTopic } from './collections.ts'
import { defineDomainCommand } from './commands.ts'
import { defineMethod } from './rpc.ts'
export const ProviderId = z
  .string()
  .regex(/^(claude|codex|openai-review|replay|acp:[a-z0-9-]{1,40}|terminal:[a-z0-9-]{1,40})$/)
export type ProviderId = z.infer<typeof ProviderId>
export const EffortLevel = z.enum(['low', 'medium', 'high', 'xhigh', 'max'])
export type EffortLevel = z.infer<typeof EffortLevel>
// Providers define their own permission modes, so the id is open-ended.
export const PermissionModeId = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/)
export type PermissionModeId = z.infer<typeof PermissionModeId>
export const AuthSource = z.enum([
  'unknown',
  'subscription',
  'api_key',
  'bedrock',
  'vertex',
  'foundry',
  'other',
])
export type AuthSource = z.infer<typeof AuthSource>
export const AuthMode = z.enum(['auto', 'subscription', 'api_key'])
export type AuthMode = z.infer<typeof AuthMode>
const executablePath = z.string().max(4096)
export const ProviderProblem = z.object({
  code: z.enum([
    'not_installed',
    'executable_invalid',
    'cli_too_old',
    'cli_older_than_sdk',
    'version_unknown',
    'api_key_missing',
  ]),
  message: z.string().max(500),
})
export type ProviderProblem = z.infer<typeof ProviderProblem>
export const ProviderStatus = z.object({
  installed: z.boolean(),
  version: z.string().max(40).nullable(),
  executablePath: executablePath.nullable(),
  auth: AuthSource,
  problems: z.array(ProviderProblem).max(10),
  checkedAt: z.iso.datetime(),
})
export type ProviderStatus = z.infer<typeof ProviderStatus>
export const PermissionModeInfo = z.object({
  id: PermissionModeId,
  risk: z.enum(['supervised', 'edits', 'plan', 'unsupervised']),
})
export type PermissionModeInfo = z.infer<typeof PermissionModeInfo>
export const Capabilities = z.object({
  transcript: z.enum(['structured', 'terminal']),
  resume: z.boolean(),
  fork: z.boolean(),
  rollback: z.boolean(),
  steer: z.enum(['immediate', 'between_tools']).nullable(),
  interrupt: z.boolean(),
  approvals: z.boolean(),
  questions: z.boolean(),
  planMode: z.boolean(),
  images: z.boolean(),
  subagents: z.boolean(),
  usage: z.enum(['cost', 'tokens']).nullable(),
  rateLimitSignals: z.boolean(),
  modelSwitch: z.boolean(),
  effortSwitch: z.boolean(),
  permissionModes: z.array(PermissionModeInfo).min(1).max(12),
})
export type Capabilities = z.infer<typeof Capabilities>
export const ModelInfo = z.object({
  id: z.string().min(1).max(120),
  label: z.string().min(1).max(120),
  efforts: z.array(EffortLevel).max(5),
  defaultEffort: EffortLevel.nullable(),
  contextWindow: z.int().positive().nullable(),
  isDefault: z.boolean(),
})
export type ModelInfo = z.infer<typeof ModelInfo>
export const QuotaSignal = z.object({
  status: z.enum(['allowed', 'warning', 'rejected']),
  window: z.string().max(40).nullable(),
  utilization: z.number().min(0).max(1).nullable(),
  resetsAt: z.iso.datetime().nullable(),
  observedAt: z.iso.datetime(),
})
export type QuotaSignal = z.infer<typeof QuotaSignal>
export const ProviderEntry = z.object({
  id: ProviderId,
  capabilities: Capabilities,
  status: ProviderStatus.nullable(),
  settings: z.object({ executablePath: executablePath.nullable(), authMode: AuthMode }),
  quota: QuotaSignal.nullable(),
  updatedAt: z.iso.datetime(),
})
export type ProviderEntry = z.infer<typeof ProviderEntry>
export const PROVIDERS_COLLECTION = 'providers'
export const providersTopic = defineCollectionTopic({
  name: 'providers',
  scope: 'read',
  collection: PROVIDERS_COLLECTION,
  entity: ProviderEntry,
})
const providerRef = z.object({ providerId: ProviderId })
// The executable path is a security boundary: only admin sessions may change it.
export const configureProvider = defineDomainCommand({
  name: 'provider.configure',
  scope: 'admin',
  input: providerRef.extend({ executablePath: z.string().min(1).max(4096).nullable() }),
})
// The auth mode is not a security boundary, so write sessions may change it.
export const setProviderAuthMode = defineDomainCommand({
  name: 'provider.set_auth_mode',
  scope: 'write',
  input: providerRef.extend({ authMode: AuthMode }),
})
export const refreshProvider = defineDomainCommand({
  name: 'provider.refresh',
  scope: 'write',
  input: providerRef,
})
export const listProviderModels = defineMethod({
  name: 'provider.models',
  scope: 'read',
  params: providerRef,
  result: z.object({ models: z.array(ModelInfo).max(100) }),
})
export const ProviderRejection = z.enum(['provider_unknown', 'executable_invalid'])
export type ProviderRejection = z.infer<typeof ProviderRejection>
