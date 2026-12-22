import {
  decodeRpcServerMessage,
  type TopicDef,
  type LiveTopicDef,
  type RpcError,
  type MethodDef,
  type Timers,
  type Logger,
  type RpcServerMessage,
} from '@braskit/contracts'
import { RpcCallError, validate } from './errors.ts'
export type RpcLink = { send(text: string): void }
export type SubscriptionListener<S, D> = {
  snapshot(data: S, seq: number): void
  delta(data: D, seq: number): void
  resumed?(from: number): void
  end?(error?: RpcError): void
}
export type LiveSubscriptionListener<S, L> = {
  snapshot(data: S, seq: number): void
  live(data: L): void
  end?(error?: RpcError): void
}
export interface RpcClient {
  subscribeLive<P, S, L>(
    def: LiveTopicDef<P, S, L>,
    params: P,
    listener: LiveSubscriptionListener<S, L>,
  ): () => void
  subscribe<P, S, D>(
    def: TopicDef<P, S, D>,
    params: P,
    listener: SubscriptionListener<S, D>,
  ): () => void
  dispose(): void
  call<P, R>(def: MethodDef<P, R>, params: P): Promise<R>
  attach(link: RpcLink): void
  detach(): void
  receive(text: string): void
}
type Result = Extract<RpcServerMessage, { type: 'result' }>
type Pending = {
  text: string
  replay: boolean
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
  let disposed = false
  const unavailable = () => new RpcCallError('unavailable', 'Client disposed')
  const disconnected = () => new RpcCallError('unavailable', 'Connection unavailable')
  const subs = new Map<
    number,
    { send(): void; receive(msg: Exclude<RpcServerMessage, Result>): void }
  >()
  let nextId = 1
  const pending = new Map<number, Pending>()
  // A link that throws counts as absent: replayable work stays for the next attach.
  function transmit(text: string, logFailure = true): boolean {
    if (!link) return false
    try {
      link.send(text)
      return true
    } catch (cause) {
      if (logFailure) options.logger?.warn('RPC send failed', { cause })
      return false
    }
  }
  function take(id: number) {
    const call = pending.get(id)
    if (call) {
      pending.delete(id)
      options.timers.clearTimeout(call.timer)
    }
    return call
  }
  function discardOneLinkCalls() {
    for (const [id, call] of pending) if (!call.replay) take(id)?.reject(disconnected())
  }
  return {
    subscribeLive(def, params, listener) {
      const id = nextId++
      let ready = false
      function unsubscribe() {
        if (subs.delete(id)) transmit(JSON.stringify({ type: 'unsubscribe', id }))
      }
      if (disposed) {
        listener.end?.({ code: 'unavailable', message: 'Client disposed' })
        return unsubscribe
      }
      let request: string
      try {
        const checked = validate(def.params, params, 'bad_request')
        request = JSON.stringify({ type: 'subscribe', topic: def.name, id, params: checked })
      } catch {
        listener.end?.({ code: 'bad_request', message: 'Invalid parameters' })
        return unsubscribe
      }
      function send() {
        ready = false
        transmit(request)
      }
      subs.set(id, {
        send,
        receive(msg) {
          if (msg.type === 'sub_end') {
            subs.delete(id)
            listener.end?.(msg.error)
            return
          }
          let deliver: () => void
          try {
            if (msg.type === 'snapshot') {
              const data = validate(def.snapshot, msg.data, 'internal')
              ready = true
              deliver = () => listener.snapshot(data, msg.seq)
            } else if (msg.type === 'live' && ready) {
              const data = validate(def.live, msg.data, 'internal')
              deliver = () => listener.live(data)
            } else return
          } catch {
            unsubscribe()
            listener.end?.({ code: 'internal', message: 'Internal error' })
            return
          }
          deliver()
        },
      })
      send()
      return unsubscribe
    },
    async call(def, params) {
      if (disposed) throw unavailable()
      const replay = def.replay !== false
      const original = link
      if (!replay && !original) throw disconnected()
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
      if (!replay && link !== original) throw disconnected()
      return new Promise((resolve, reject) => {
        const timer = options.timers.setTimeout(
          () => take(id)?.reject(new RpcCallError('timeout', 'Call timed out')),
          options.callTimeoutMs ?? 30000,
        )
        pending.set(id, {
          text,
          replay,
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
        if (!transmit(text, replay) && !replay) take(id)?.reject(disconnected())
      })
    },
    subscribe(def, params, listener) {
      const id = nextId++
      let seq: number | undefined
      function unsubscribe() {
        if (subs.delete(id)) transmit(JSON.stringify({ type: 'unsubscribe', id }))
      }
      if (disposed) {
        listener.end?.({ code: 'unavailable', message: 'Client disposed' })
        return unsubscribe
      }
      let request: object
      try {
        const checked = validate(def.params, params, 'bad_request')
        request = { type: 'subscribe', topic: def.name, id, params: checked }
        // Params that cannot be serialized must fail here, not on every later attach.
        JSON.stringify(request)
      } catch (cause) {
        const message = cause instanceof Error ? cause.message.slice(0, 500) : ''
        listener.end?.({ code: 'bad_request', message: message || 'Invalid parameters' })
        return unsubscribe
      }
      function send() {
        transmit(JSON.stringify({ ...request, resumeFrom: seq }))
      }
      subs.set(id, {
        send,
        receive(msg) {
          if (msg.type === 'sub_end') {
            subs.delete(id)
            listener.end?.(msg.error)
            return
          }
          if (msg.type === 'resumed') {
            listener.resumed?.(msg.from)
            return
          }
          if (msg.type === 'delta' && seq !== undefined && msg.seq <= seq) return
          let deliver: () => void
          try {
            if (msg.type === 'delta') {
              const data = validate(def.delta, msg.data, 'internal')
              deliver = () => listener.delta(data, msg.seq)
            } else if (msg.type === 'snapshot') {
              const data = validate(def.snapshot, msg.data, 'internal')
              deliver = () => listener.snapshot(data, msg.seq)
            } else return
          } catch {
            unsubscribe()
            listener.end?.({ code: 'internal', message: 'Internal error' })
            return
          }
          seq = msg.seq
          deliver()
        },
      })
      send()
      return unsubscribe
    },
    dispose() {
      disposed = true
      link = undefined
      subs.clear()
      for (const id of pending.keys()) take(id)?.reject(unavailable())
    },
    attach(newLink) {
      if (disposed) return
      if (newLink !== link) discardOneLinkCalls()
      link = newLink
      // A synchronous link runs listeners from inside send, so both copies are taken
      // before the first send and every entry is rechecked before its own.
      const resubscribe = [...subs]
      const resend = [...pending]
      for (const [id, sub] of resubscribe) if (link === newLink && subs.get(id) === sub) sub.send()
      for (const [id, call] of resend)
        if (call.replay && link === newLink && pending.get(id) === call) transmit(call.text)
    },
    detach() {
      link = undefined
      discardOneLinkCalls()
    },
    receive(text) {
      const msg = decodeRpcServerMessage(text)
      if (!msg) return
      try {
        if (msg.type === 'result') take(msg.id)?.reply(msg)
        else subs.get(msg.sub)?.receive(msg)
      } catch (cause) {
        options.logger?.error('RPC listener failed', { cause })
      }
    },
  }
}
