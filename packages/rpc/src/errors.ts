import type { JsonValue, RpcErrorCode } from '@braskit/contracts'
import type { z } from 'zod'
export class RpcFailure extends Error {
  readonly code: RpcErrorCode
  readonly data?: JsonValue
  constructor(code: RpcErrorCode, message: string, data?: JsonValue) {
    super(message)
    this.code = code
    if (data !== undefined) this.data = data
  }
}
export function validate<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: 'bad_request' | 'internal',
): T {
  let message = 'Invalid parameters'
  try {
    const parsed = schema.safeParse(value)
    if (parsed.success) return parsed.data
    message = parsed.error.issues
      .map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '))
      .join(', ')
      .slice(0, 500)
  } catch {}
  throw new RpcFailure(
    code,
    code === 'internal' ? 'Internal error' : message || 'Invalid parameters',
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
