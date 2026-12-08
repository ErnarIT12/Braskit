import { decodeServerMessage, PROTOCOL_VERSION, type ClientHello } from '@braskit/contracts'
import type { ServerEndpoint } from './server-url.ts'
export type ConnectionState =
  | { status: 'connecting' }
  | { status: 'connected'; server: { name: string; version: string }; protocol: number }
  | { status: 'incompatible'; message: string; supported: number[] }
  | { status: 'unauthorized'; message: string }
  | { status: 'failed'; message: string }
  | { status: 'closed'; code: number }
export type ConnectionEvent =
  | { type: 'message'; raw: string }
  | { type: 'close'; code: number }
  | { type: 'socket-error' }
export function reduceConnection(state: ConnectionState, event: ConnectionEvent): ConnectionState {
  if (state.status === 'connected')
    return event.type === 'close' ? { status: 'closed', code: event.code } : state
  if (state.status !== 'connecting') return state
  if (event.type !== 'message')
    return { status: 'failed', message: 'Cannot reach the Braskit server' }
  const message = decodeServerMessage(event.raw)
  if (!message) return { status: 'failed', message: 'Unexpected message from server' }
  if (message.type === 'welcome')
    return { status: 'connected', server: message.server, protocol: message.protocol }
  if (message.code === 'protocol_mismatch')
    return { status: 'incompatible', message: message.message, supported: message.supported }
  if (message.code === 'unauthorized') return { status: 'unauthorized', message: message.message }
  return { status: 'failed', message: message.message }
}
export function openConnection(
  { url, token }: ServerEndpoint,
  onState: (state: ConnectionState) => void,
  WebSocketImpl: typeof WebSocket = WebSocket,
): () => void {
  let state: ConnectionState = { status: 'connecting' }
  onState(state)
  function dispatch(event: ConnectionEvent) {
    const next = reduceConnection(state, event)
    if (next === state) return
    state = next
    onState(state)
  }
  let socket: WebSocket
  try {
    socket = new WebSocketImpl(url)
  } catch {
    dispatch({ type: 'socket-error' })
    return () => {}
  }
  socket.onopen = () => {
    const hello: ClientHello = {
      type: 'hello',
      token,
      protocol: PROTOCOL_VERSION,
      client: { name: 'braskit-web', version: __BRASKIT_WEB_VERSION__ },
    }
    socket.send(JSON.stringify(hello))
  }
  socket.onmessage = ({ data }: MessageEvent<unknown>) =>
    dispatch({ type: 'message', raw: typeof data === 'string' ? data : '' })
  socket.onerror = () => dispatch({ type: 'socket-error' })
  socket.onclose = ({ code }) => dispatch({ type: 'close', code })
  return () => {
    socket.onopen = null
    socket.onmessage = null
    socket.onerror = null
    socket.onclose = null
    socket.close()
  }
}
