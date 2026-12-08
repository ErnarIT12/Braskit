import {
  decodeRpcServerMessage,
  type MethodDef,
  type Timers,
  type Logger,
  type RpcServerMessage,
} from '@braskit/contracts'
import { RpcCallError, validate } from './errors.ts'
export type RpcLink = { send(text: string): void }
export interface RpcClient {
  call<P, R>(def: MethodDef<P, R>, params: P): Promise<R>
  attach(link: RpcLink): void
  detach(): void
  receive(text: string): void
}
type Result = Extract<RpcServerMessage, { type: 'result' }>
type Pending = {
  text: string
  timer: unknown
  reply(msg: Result): void
  reject(error: RpcCallError): void
}
export function createRpcClient(options: {
  timers: Timers
  callTimeoutMs?: number
  logger?: Logger
}): RpcClient {
  let link: RpcLink | undefined
  let nextId = 1
  const pending = new Map<number, Pending>()
  function take(id: number) {
    const call = pending.get(id)
    if (call) {
      pending.delete(id)
      options.timers.clearTimeout(call.timer)
    }
    return call
  }
  return {
    async call(def, params) {
      let text: string
      const id = nextId++
      try {
        text = JSON.stringify({
          type: 'call',
          id,
          method: def.name,
          params: validate(def.params, params, 'bad_request'),
        })
      } catch (cause) {
        throw new RpcCallError(
          'bad_request',
          cause instanceof Error ? cause.message : 'Invalid parameters',
        )
      }
      return new Promise((resolve, reject) => {
        const timer = options.timers.setTimeout(
          () => take(id)?.reject(new RpcCallError('timeout', 'Call timed out')),
          options.callTimeoutMs ?? 30000,
        )
        pending.set(id, {
          text,
          timer,
          reject,
          reply(msg) {
            if (!msg.ok) {
              reject(new RpcCallError(msg.error.code, msg.error.message, msg.error.data))
              return
            }
            try {
              resolve(validate(def.result, msg.value, 'internal'))
            } catch {
              reject(new RpcCallError('internal', 'Internal error'))
            }
          },
        })
        link?.send(text)
      })
    },
    attach(newLink) {
      link = newLink
      for (const call of pending.values()) link.send(call.text)
    },
    detach() {
      link = undefined
    },
    receive(text) {
      const msg = decodeRpcServerMessage(text)
      if (msg?.type === 'result') take(msg.id)?.reply(msg)
    },
  }
}
