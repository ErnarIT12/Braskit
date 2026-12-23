import type { Clock, Logger, CollectionOp } from '@braskit/contracts'
import type { EffectCommand, Actor, DomainModule, StoredEvent } from './types.ts'
import type { CoreStorage } from './storage.ts'
export type CommandInput = { id: string; type: string; payload: unknown; actor: Actor }
export type CommandOutcome =
  | { status: 'accepted'; position: number; result: unknown; duplicate: boolean }
  | { status: 'rejected'; code: string; message: string; duplicate: boolean }
export type CommitBatch = { position: number; events: StoredEvent[]; ops: CollectionOp[] }
export interface EventCore {
  settleEffect(input: {
    effectId: number
    outcome: 'done' | 'failed' | 'abandoned'
    commands: EffectCommand[]
    error?: string
  }): void
  onCommit(listener: (batch: CommitBatch) => void): () => void
  findOutcome(commandId: string, type: string): CommandOutcome | null
  execute(command: CommandInput): CommandOutcome
  position(): number
}
// Rejections that point to a bug in the effect handler, not a domain decision.
const brokenCommandCodes = new Set(['unknown_command', 'invalid_payload', 'duplicate_command_id'])
export function createEventCore(options: {
  storage: CoreStorage
  modules: DomainModule[]
  clock: Clock
  newId(): string
  logger?: Logger
}): EventCore {
  const { storage, modules, clock, newId } = options
  const commands = new Map(modules.flatMap((m) => Object.entries(m.commands)))
  const schemas = new Map(modules.flatMap((m) => Object.entries(m.events)))
  function findOutcome(commandId: string, type: string): CommandOutcome | null {
    const r = storage.findReceipt(commandId)
    if (!r) return null
    if (r.type !== type)
      return {
        status: 'rejected',
        code: 'duplicate_command_id',
        message: 'Command ID belongs to another command type',
        duplicate: true,
      }
    return r.outcome === 'accepted'
      ? { status: 'accepted', position: r.position, result: r.result, duplicate: true }
      : { status: 'rejected', code: r.code, message: r.message, duplicate: true }
  }
  const listeners = new Set<(batch: CommitBatch) => void>()
  let active: CommitBatch | undefined
  function transact<T>(fn: (batch: CommitBatch) => T): T {
    if (active) return fn(active)
    const batch: CommitBatch = { position: 0, events: [], ops: [] }
    const result = storage.transaction(() => {
      active = batch
      try {
        return fn(batch)
      } finally {
        active = undefined
      }
    })
    // The transaction has committed. Do not make listener delivery depend on another
    // database read: this batch already contains the exact appended positions in order.
    const last = batch.events.at(-1)
    if (last) {
      batch.position = last.position
      for (const listener of listeners) {
        try {
          listener(batch)
        } catch (error) {
          options.logger?.error('Commit listener failed', { error })
        }
      }
    }
    return result
  }
  function execute({ id, type, payload, actor }: CommandInput): CommandOutcome {
    const previous = findOutcome(id, type)
    if (previous) return previous
    const spec = commands.get(type)
    if (!spec)
      return {
        status: 'rejected',
        code: 'unknown_command',
        message: 'Unknown command',
        duplicate: false,
      }
    const parsed = spec.payload.safeParse(payload)
    if (!parsed.success)
      return {
        status: 'rejected',
        code: 'invalid_payload',
        message: 'Invalid payload',
        duplicate: false,
      }
    const now = clock.now(),
      meta = { commandId: id, type, receivedAt: now }
    return transact((batch) => {
      const decision = spec.decide(parsed.data, {
        read: storage,
        now,
        newId,
        actor,
        commandId: id,
        countAcceptedReceipts: storage.countAcceptedReceipts,
      })
      if (decision.kind === 'reject') {
        const { code, message } = decision
        storage.saveReceipt({ ...meta, outcome: 'rejected', code, message })
        return { status: 'rejected', code, message, duplicate: false }
      }
      if (decision.effects?.length && !decision.events.length)
        throw Error('Effects require at least one event')
      for (const event of decision.events) {
        const schema = schemas.get(event.type)
        if (!schema) throw Error('Unknown event: ' + event.type)
        const stored = storage.appendEvents(
          [{ ...event, data: schema.data.parse(event.data), version: schema.version }],
          { commandId: id, occurredAt: now },
        )
        for (const row of stored) {
          batch.events.push(row)
          for (const module of modules) {
            const ops = module.project(row, storage)
            storage.applyOps(ops)
            batch.ops.push(...ops)
          }
        }
      }
      storage.enqueueEffects(decision.effects ?? [], { now })
      const position = storage.position(),
        result = decision.result ?? null
      storage.saveReceipt({ ...meta, outcome: 'accepted', position, result })
      return { status: 'accepted', position, result, duplicate: false }
    })
  }
  return {
    settleEffect({ effectId, outcome, commands: results, error }) {
      transact(() => {
        if (outcome === 'done') storage.completeEffect(effectId)
        else if (outcome === 'abandoned') storage.abandonEffect(effectId)
        else storage.failEffect(effectId, error ?? 'failed')
        results.forEach((cmd, index) => {
          const result = execute({
            ...cmd,
            id: `effect:${effectId}:${index}`,
            actor: { kind: 'effect', id: String(effectId) },
          })
          if (result.status !== 'rejected') return
          const { code, message } = result
          options.logger?.[brokenCommandCodes.has(code) ? 'error' : 'warn'](
            'Effect command rejected',
            { effectId, index, type: cmd.type, code, message },
          )
        })
      })
    },
    onCommit(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    findOutcome,
    execute,
    position: () => storage.position(),
  }
}
