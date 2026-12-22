import { z } from 'zod'
export const Scope = z.enum(['read', 'write', 'terminal', 'admin'])
export type Scope = z.infer<typeof Scope>
export const ALL_SCOPES: readonly Scope[] = Scope.options
export type SessionInfo = { id: string; scopes: readonly Scope[] }
export const RpcErrorCode = z.enum([
  'bad_request',
  'unknown_method',
  'unknown_topic',
  'forbidden',
  'rejected',
  'unavailable',
  'timeout',
  'internal',
])
export type RpcErrorCode = z.infer<typeof RpcErrorCode>
export const RpcError = z.object({
  code: RpcErrorCode,
  message: z.string().min(1).max(500),
  data: z.json().optional(),
})
export type RpcError = z.infer<typeof RpcError>
export type JsonValue = z.infer<ReturnType<typeof z.json>>
const id = z.int().positive()
const position = z.int().nonnegative()
const name = z.string().min(1).max(64)
export const CallMessage = z.object({
  type: z.literal('call'),
  id,
  method: name,
  params: z.unknown(),
})
export const SubscribeMessage = z.object({
  type: z.literal('subscribe'),
  id,
  topic: name,
  params: z.unknown(),
  resumeFrom: position.optional(),
})
export const UnsubscribeMessage = z.object({ type: z.literal('unsubscribe'), id })
export const ResultMessage = z.discriminatedUnion('ok', [
  z.object({ type: z.literal('result'), id, ok: z.literal(true), value: z.unknown() }),
  z.object({ type: z.literal('result'), id, ok: z.literal(false), error: RpcError }),
])
export const SnapshotMessage = z.object({
  type: z.literal('snapshot'),
  sub: id,
  seq: position,
  data: z.unknown(),
})
export const ResumedMessage = z.object({ type: z.literal('resumed'), sub: id, from: position })
export const DeltaMessage = z.object({
  type: z.literal('delta'),
  sub: id,
  seq: z.int().positive(),
  data: z.unknown(),
})
export const LiveMessage = z.object({ type: z.literal('live'), sub: id, data: z.unknown() })
export const SubEndMessage = z.object({
  type: z.literal('sub_end'),
  sub: id,
  error: RpcError.optional(),
})
const clientMessage = z.discriminatedUnion('type', [
  CallMessage,
  SubscribeMessage,
  UnsubscribeMessage,
])
const serverMessage = z.discriminatedUnion('type', [
  ResultMessage,
  SnapshotMessage,
  ResumedMessage,
  DeltaMessage,
  LiveMessage,
  SubEndMessage,
])
export type RpcClientMessage = z.infer<typeof clientMessage>
export type RpcServerMessage = z.infer<typeof serverMessage>
function decode<T>(raw: string, schema: z.ZodType<T>): T | null {
  try {
    const value: unknown = JSON.parse(raw)
    return schema.safeParse(value).data ?? null
  } catch {
    return null
  }
}
export function decodeRpcClientMessage(raw: string): RpcClientMessage | null {
  return decode(raw, clientMessage)
}
export function decodeRpcServerMessage(raw: string): RpcServerMessage | null {
  return decode(raw, serverMessage)
}
export type MethodDef<P, R> = {
  kind: 'method'
  name: string
  scope: Scope
  /** Client-local delivery policy: never queue or repeat across a changed link. */
  replay?: false
  params: z.ZodType<P>
  result: z.ZodType<R>
}
export function defineMethod<P, R>(def: Omit<MethodDef<P, R>, 'kind'>): MethodDef<P, R> {
  return { ...def, kind: 'method' }
}
export type TopicDef<P, S, D> = {
  kind: 'topic'
  name: string
  scope: Scope
  params: z.ZodType<P>
  snapshot: z.ZodType<S>
  delta: z.ZodType<D>
}
export function defineTopic<P, S, D>(def: Omit<TopicDef<P, S, D>, 'kind'>): TopicDef<P, S, D> {
  return { ...def, kind: 'topic' }
}
export type LiveTopicDef<P, S, L> = {
  kind: 'live'
  name: string
  scope: Scope
  params: z.ZodType<P>
  snapshot: z.ZodType<S>
  live: z.ZodType<L>
}
export function defineLiveTopic<P, S, L>(
  def: Omit<LiveTopicDef<P, S, L>, 'kind'>,
): LiveTopicDef<P, S, L> {
  return { ...def, kind: 'live' }
}
