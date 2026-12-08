import { RpcError, type JsonValue, type RpcErrorCode } from '@braskit/contracts'
import type { z } from 'zod'
export class RpcFailure extends Error {
  readonly code: RpcErrorCode
  readonly data?: JsonValue
  constructor(code: RpcErrorCode, message: string, data?: JsonValue, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    if (data !== undefined) this.data = data
  }
}
// The wire form of a handler failure. Internal failures never expose their details.
export function toRpcError(cause: unknown): RpcError {
  if (!(cause instanceof RpcFailure) || cause.code === 'internal')
    return { code: 'internal', message: 'Internal error' }
  const { code, data } = cause
  const error: RpcError = { code, message: cause.message.slice(0, 500) || code }
  if (data === undefined) return error
  try {
    // A plain JSON copy that passes the wire schema: sending it cannot throw and the
    // peer can decode it. Data that cannot make that trip is left out.
    return RpcError.parse(JSON.parse(JSON.stringify({ ...error, data })))
  } catch {
    return error
  }
}
export function validate<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: 'bad_request' | 'internal',
): T {
  let message = 'Invalid parameters'
  let failure: unknown
  try {
    const parsed = schema.safeParse(value)
    if (parsed.success) return parsed.data
    failure = parsed.error
    message = parsed.error.issues
      .map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '))
      .join(', ')
      .slice(0, 500)
  } catch (cause) {
    failure = cause
  }
  throw new RpcFailure(
    code,
    code === 'internal' ? 'Internal error' : message || 'Invalid parameters',
    undefined,
    { cause: failure },
  )
}
export class RpcCallError extends Error {
  readonly code: RpcErrorCode
  readonly data?: unknown
  constructor(code: RpcErrorCode, message: string, data?: unknown) {
    super(message)
    this.code = code
    this.data = data
  }
}
