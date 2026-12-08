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
  saveReceipt(receipt: CommandReceipt): void
  enqueueEffects(effects: readonly EffectRequest[], meta: { now: number }): void
  claimEffects(input: { now: number; limit: number }): OutboxRow[]
  completeEffect(id: number): void
  retryEffect(id: number, input: { nextAttemptAt: number; error: string }): void
  failEffect(id: number, error: string): void
  listRunningEffects(): OutboxRow[]
  abandonEffect(id: number): void
  nextEffectDueAt(): number | null
}
