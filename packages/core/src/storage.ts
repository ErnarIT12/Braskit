import type { CollectionOp } from '@braskit/contracts'
import type { ReadModel, NewEvent, StoredEvent, EffectRequest } from './types.ts'
export type CommandReceipt = { commandId: string; type: string; receivedAt: number } & (
  | { outcome: 'accepted'; position: number; result: unknown }
  | { outcome: 'rejected'; code: string; message: string }
)
export type OutboxRow = EffectRequest & {
  id: number
  status: 'pending' | 'running' | 'done' | 'failed' | 'abandoned'
  attempts: number
  nextAttemptAt: number
  lastError: string | null
}
export interface CoreStorage extends ReadModel {
  transaction<T>(fn: () => T): T
  position(): number
  appendEvents(
    events: Array<NewEvent & { version: number }>,
    meta: { commandId: string; occurredAt: number },
  ): StoredEvent[]
  applyOps(ops: readonly CollectionOp[]): void
  findReceipt(commandId: string): CommandReceipt | null
  countAcceptedReceipts(type: string, limit: number): number
  saveReceipt(receipt: CommandReceipt): void
  enqueueEffects(effects: readonly EffectRequest[], meta: { now: number }): void
  claimEffects(input: { now: number; limit: number }): OutboxRow[]
  completeEffect(id: number): void
  retryEffect(id: number, input: { nextAttemptAt: number; error: string }): void
  failEffect(id: number, error: string): void
  listRunningEffects(): OutboxRow[]
  abandonEffect(id: number): void
  abandonPendingEffects(typePrefix: string): OutboxRow[]
  nextEffectDueAt(): number | null
}
const effectTypePrefix = /^[a-z][a-z0-9.]{0,63}$/
// A prefix names whole dotted namespaces: it has to end with a dot, so 'agent.' never reaches
// 'agents.x' or 'agentx'. The pattern also keeps out the characters that LIKE treats as wildcards.
export function parseEffectTypePrefix(prefix: string): string {
  if (!effectTypePrefix.test(prefix) || !prefix.endsWith('.'))
    throw Error('Invalid effect type prefix')
  return prefix
}
