import type { z } from 'zod'
import type { Entity, CollectionOp } from '@braskit/contracts'
export type Actor = { kind: 'user' | 'system' | 'effect'; id: string }
export type NewEvent = { stream: string; type: string; data: unknown }
export type StoredEvent = NewEvent & {
  version: number
  position: number
  commandId: string
  occurredAt: number
}
export type EffectRequest = { type: string; lane: string; payload: unknown }
export type EffectCommand = { type: string; payload: unknown }
export type Decision =
  | { kind: 'accept'; events: NewEvent[]; effects?: EffectRequest[]; result?: unknown }
  | { kind: 'reject'; code: string; message: string }
export type ReadModel = {
  get(collection: string, id: string): Entity | null
  findOne(collection: string, field: string, value: string): Entity | null
  list(collection: string): Entity[]
}
export type DecideContext = {
  read: ReadModel
  now: number
  newId(): string
  actor: Actor
  commandId: string
}
export type CommandSpec = {
  payload: z.ZodType
  decide(payload: unknown, ctx: DecideContext): Decision
}
export function command<P>(
  payload: z.ZodType<P>,
  decide: (payload: P, ctx: DecideContext) => Decision,
): CommandSpec {
  return { payload, decide: (parsed, ctx) => decide(parsed as P, ctx) }
}
export type DomainModule = {
  name: string
  commands: Record<string, CommandSpec>
  events: Record<string, { version: number; data: z.ZodType }>
  project(event: StoredEvent, read: ReadModel): CollectionOp[]
}
