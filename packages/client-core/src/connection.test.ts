import { expect, it } from 'vitest'
import { createClientSession } from './index.ts'
import { fixture, welcome } from './test/fake-websocket.ts'
it('authenticates and exposes the welcome session', async () => {
  const f = fixture(),
    s = createClientSession(f.options)
  await Promise.resolve()
  const socket = f.sockets[0]!
  socket.open()
  expect(JSON.parse(socket.sent[0]!)).toEqual({
    type: 'hello',
    protocol: 1,
    client: f.options.client,
    token: f.token,
  })
  socket.message(welcome)
  expect(s.connection.getState()).toEqual({
    status: 'open',
    protocol: 1,
    server: welcome.server,
    session: welcome.session,
  })
  s.dispose()
  expect(socket.closed).toBe(true)
  expect(f.jobs.size).toBe(0)
})
