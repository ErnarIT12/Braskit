import type { WebSocketServer } from 'ws'
import {
  checkHello,
  decodeClientMessage,
  PROTOCOL_VERSION,
  SERVER_NAME,
  WS_CLOSE_BAD_MESSAGE,
  WS_CLOSE_HELLO_TIMEOUT,
  WS_CLOSE_PROTOCOL_MISMATCH,
  type ServerWelcome,
} from '@braskit/contracts'

export function attachHandshake(
  wss: WebSocketServer,
  { version, helloTimeoutMs }: { version: string; helloTimeoutMs: number },
): void {
  wss.on('connection', (socket) => {
    const timeout = setTimeout(() => socket.close(WS_CLOSE_HELLO_TIMEOUT), helloTimeoutMs)
    socket.once('close', () => clearTimeout(timeout))
    socket.on('error', () => {
      clearTimeout(timeout)
    }) // ws closes the connection on frame errors.
    socket.once('message', (data, isBinary) => {
      clearTimeout(timeout)
      if (socket.readyState !== socket.OPEN) return
      const decoded = decodeClientMessage(isBinary ? '' : data.toString())
      const error = decoded.ok ? checkHello(decoded.message) : decoded.error
      if (error) {
        socket.send(JSON.stringify(error))
        socket.close(
          error.code === 'bad_message' ? WS_CLOSE_BAD_MESSAGE : WS_CLOSE_PROTOCOL_MISMATCH,
        )
        return
      }
      const welcome: ServerWelcome = {
        type: 'welcome',
        protocol: PROTOCOL_VERSION,
        server: { name: SERVER_NAME, version },
      }
      socket.send(JSON.stringify(welcome))
    })
  })
}
