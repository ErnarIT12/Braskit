import { z } from 'zod'
import { defineTopic, type TopicDef, type Scope } from './rpc.ts'
export type Entity = { id: string } & Record<string, unknown>
export const CollectionName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
export const CollectionOp = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('upsert'),
    collection: CollectionName,
    entity: z.looseObject({ id: z.string() }),
  }),
  z.object({ op: z.literal('remove'), collection: CollectionName, id: z.string() }),
])
export type CollectionOp = z.infer<typeof CollectionOp>
export type CollectionSnapshot<E> = { items: E[] }
export type CollectionDelta<E> = { upsert: E[]; remove: string[] }
export type CollectionTopicDef<E> = TopicDef<
  Record<string, never>,
  CollectionSnapshot<E>,
  CollectionDelta<E>
> & { collection: string }
export function defineCollectionTopic<E extends Entity>({
  name,
  scope,
  collection,
  entity,
}: {
  name: string
  scope: Scope
  collection: string
  entity: z.ZodType<E>
}): CollectionTopicDef<E> {
  return {
    ...defineTopic({
      name,
      scope,
      params: z.strictObject({}),
      snapshot: z.object({ items: z.array(entity) }),
      delta: z.object({ upsert: z.array(entity), remove: z.array(z.string()) }),
    }),
    collection: CollectionName.parse(collection),
  }
}
export type CollectionPage<E> = { items: E[]; hasMore: boolean }
export type CollectionQueryTopicDef<P, E> = TopicDef<P, CollectionPage<E>, CollectionDelta<E>> & {
  collection: string
  entity: z.ZodType<E>
  match(params: P, entity: E): boolean
}
export function defineCollectionQueryTopic<P, E extends Entity>({
  name,
  scope,
  collection,
  entity,
  params,
  match,
}: {
  name: string
  scope: Scope
  collection: string
  entity: z.ZodType<E>
  params: z.ZodType<P>
  match(params: P, entity: E): boolean
}): CollectionQueryTopicDef<P, E> {
  return {
    ...defineTopic({
      name,
      scope,
      params,
      snapshot: z.object({ items: z.array(entity), hasMore: z.boolean() }),
      delta: z.object({ upsert: z.array(entity), remove: z.array(z.string()) }),
    }),
    collection: CollectionName.parse(collection),
    entity,
    match,
  }
}
