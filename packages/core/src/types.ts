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
  listWhere(
    collection: string,
    where: Readonly<Record<string, string | number>>,
    page?: ListPage,
  ): Entity[]
}
export type ListPage = {
  orderBy: string
  direction: 'asc' | 'desc'
  limit: number
  after?: number
}
export type ListQuery = {
  filters: ReadonlyArray<readonly [field: string, value: string | number]>
  page: ListPage | undefined
}
const fieldName = /^[a-zA-Z][a-zA-Z0-9]{0,63}$/
// Validates a field query before any storage turns it into text or compares values. Filters come
// back sorted by field name so the same conditions always produce the same query.
export function parseListQuery(
  where: Readonly<Record<string, string | number>>,
  page?: ListPage,
): ListQuery {
  const filters = Object.keys(where)
    .sort()
    .map((field) => {
      const value: unknown = where[field]
      if (!fieldName.test(field)) throw Error('Invalid field')
      if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value)))
        throw Error('Invalid field value')
      return [field, value] as const
    })
  if (!filters.length) throw Error('Expected at least one condition')
  if (page) {
    if (!fieldName.test(page.orderBy)) throw Error('Invalid field')
    if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > 1000)
      throw Error('Invalid limit')
    if (page.after !== undefined && !Number.isFinite(page.after)) throw Error('Invalid boundary')
    if (page.direction !== 'asc' && page.direction !== 'desc') throw Error('Invalid direction')
  }
  return { filters, page }
}
export type DecideContext = {
  read: ReadModel
  now: number
  newId(): string
  actor: Actor
  commandId: string
  countAcceptedReceipts(type: string, limit: number): number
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
