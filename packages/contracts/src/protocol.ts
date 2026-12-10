import { z } from 'zod'

import { Scope } from './rpc.ts'
export const APP_ORIGIN = 'braskit://app'
export const WS_CLOSE_UNAUTHORIZED = 4401
export type Endpoint = { wsUrl: string; token: string }
export const PROTOCOL_VERSION = 2
export const SERVER_NAME = 'braskit-server'
export const WS_PATH = '/ws'
export const WS_CLOSE_BAD_MESSAGE = 4400
export const WS_CLOSE_HELLO_TIMEOUT = 4408
export const WS_CLOSE_SLOW_CONSUMER = 4413
export const WS_CLOSE_PROTOCOL_MISMATCH = 4426

const version = z.string().min(1).max(32)

export const ClientHello = z.object({
  type: z.literal('hello'),
  token: z.string().min(32).max(256),
  protocol: z.int().positive(),
  client: z.object({ name: z.string().min(1).max(64), version }),
})
export type ClientHello = z.infer<typeof ClientHello>

export const ServerWelcome = z.object({
  type: z.literal('welcome'),
  session: z.object({ id: z.string().min(1).max(64), scopes: z.array(Scope).min(1) }),
  protocol: z.literal(PROTOCOL_VERSION),
  server: z.object({ name: z.literal(SERVER_NAME), version }),
})
export type ServerWelcome = z.infer<typeof ServerWelcome>

export const ProtocolError = z.object({
  type: z.literal('error'),
  code: z.enum(['protocol_mismatch', 'bad_message', 'unauthorized']),
  message: z.string().min(1).max(500),
  supported: z.array(z.int().positive()),
})
export type ProtocolError = z.infer<typeof ProtocolError>

export const ClientMessage = z.discriminatedUnion('type', [ClientHello])
export type ClientMessage = z.infer<typeof ClientMessage>
export const ServerMessage = z.discriminatedUnion('type', [ServerWelcome, ProtocolError])
export type ServerMessage = z.infer<typeof ServerMessage>

function readJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function protocolError(code: ProtocolError['code'], message: string): ProtocolError {
  return { type: 'error', code, message, supported: [PROTOCOL_VERSION] }
}

export function decodeClientMessage(
  raw: string,
): { ok: true; message: ClientMessage } | { ok: false; error: ProtocolError } {
  const result = ClientMessage.safeParse(readJson(raw))
  return result.success
    ? { ok: true, message: result.data }
    : { ok: false, error: protocolError('bad_message', 'Malformed message') }
}

export function checkHello(hello: ClientHello): ProtocolError | null {
  if (hello.protocol === PROTOCOL_VERSION) return null
  return protocolError(
    'protocol_mismatch',
    `Unsupported protocol ${hello.protocol}; server supports ${PROTOCOL_VERSION}`,
  )
}

export function decodeServerMessage(raw: string): ServerMessage | null {
  return ServerMessage.safeParse(readJson(raw)).data ?? null
}
