import { Hono } from 'hono'
import { PROTOCOL_VERSION, SERVER_NAME } from '@braskit/contracts'
export function createApp(version: string) {
  const app = new Hono()
  app.get('/health', (c) =>
    c.json({ ok: true, name: SERVER_NAME, version, protocol: PROTOCOL_VERSION }),
  )
  return app
}
