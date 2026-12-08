export type SocketHandlers = {
  open(): void
  message(data: string): void
  close(code: number, reason: string): void
  error(): void
}
export type SocketLike = { send(data: string): void; close(code?: number, reason?: string): void }
export type WebSocketFactory = (url: string, handlers: SocketHandlers) => SocketLike
