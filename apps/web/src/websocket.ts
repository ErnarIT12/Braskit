import type { WebSocketFactory } from '@braskit/client-core'

/** Gives the browser WebSocket the callback shape that the client session expects. */
export const browserWebSocket: WebSocketFactory = (url, handlers) => {
  const socket = new WebSocket(url)
  socket.onopen = () => handlers.open()
  socket.onmessage = ({ data }: MessageEvent<unknown>) => {
    // The protocol is text only; a binary frame is not for the session.
    if (typeof data === 'string') handlers.message(data)
  }
  socket.onerror = () => handlers.error()
  socket.onclose = ({ code, reason }) => handlers.close(code, reason)
  return {
    send: (data) => socket.send(data),
    close: (code, reason) => {
      if (code === undefined) socket.close()
      else socket.close(code, reason)
    },
  }
}
