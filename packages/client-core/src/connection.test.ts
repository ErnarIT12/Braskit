import { PROTOCOL_VERSION, addProject, projectsTopic } from '@braskit/contracts'
import { expect, it } from 'vitest'
import { createClientSession, reconnectDelay } from './index.ts'
import { fixture, welcome } from './test/fake-websocket.ts'
it('authenticates and exposes the welcome session', async () => {
  const f = fixture(),
    s = createClientSession(f.options)
  await Promise.resolve()
  const socket = f.sockets[0]!
  socket.open()
  expect(JSON.parse(socket.sent[0]!)).toEqual({
    type: 'hello',
    protocol: PROTOCOL_VERSION,
    client: f.options.client,
    token: f.token,
  })
  socket.message(welcome)
  expect(s.connection.getState()).toEqual({
    status: 'open',
    protocol: PROTOCOL_VERSION,
    server: welcome.server,
    session: welcome.session,
  })
  s.dispose()
  expect(socket.closed).toBe(true)
  expect(f.jobs.size).toBe(0)
})
it('backs off, refreshes endpoints, times out and supports immediate retry', async () => {
  expect([1, 3, 20].map((a) => reconnectDelay(a, () => (a === 20 ? 1 : 0.5)))).toEqual([
    250, 1000, 12000,
  ])
  const f = fixture(),
    s = createClientSession(f.options)
  await Promise.resolve()
  const old = f.sockets[0]!
  old.message(welcome)
  old.close()
  expect(s.connection.getState()).toMatchObject({
    status: 'reconnecting',
    attempt: 1,
    retryAt: 250,
  })
  f.advance(250)
  await Promise.resolve()
  old.message(welcome)
  expect(s.connection.getState().status).toBe('connecting')
  f.advance(10000)
  expect(f.sockets[1]!.closed).toBe(true)
  expect(s.connection.getState()).toMatchObject({ attempt: 2, retryAt: 10750 })
  s.reconnectNow()
  await Promise.resolve()
  expect(f.requests.map((r) => r.refresh)).toEqual([false, true, true])
  s.dispose()
  f.advance(20000)
  old.open()
  expect(f.sockets.every((x) => x.closed)).toBe(true)
  expect(f.jobs.size).toBe(0)
})
it('retries endpoint failures without exposing exception details', async () => {
  const f = fixture(),
    s = createClientSession({
      ...f.options,
      endpoint() {
        throw Error(f.token)
      },
    })
  await Promise.resolve()
  expect(s.connection.getState().status).toBe('reconnecting')
  expect(JSON.stringify(s.connection.getState())).not.toContain(f.token)
  s.dispose()
  expect(f.jobs.size).toBe(0)
  expect(f.sockets).toHaveLength(0)
})
it.each(['unauthorized', 'protocol_mismatch'])(
  'stops after %s and ignores trailing closes',
  async (code) => {
    const f = fixture(),
      s = createClientSession(f.options)
    for (let i = 0; i < (code === 'unauthorized' ? 2 : 1); i++) {
      await Promise.resolve()
      const socket = f.sockets[i]!
      socket.message({ type: 'error', code, message: f.token, supported: [PROTOCOL_VERSION + 1] })
      socket.close(code === 'unauthorized' ? 4401 : 4426)
    }
    expect(s.connection.getState().status).toBe(code === 'unauthorized' ? code : 'incompatible')
    await Promise.resolve()
    expect(f.sockets).toHaveLength(code === 'unauthorized' ? 2 : 1)
    if (code === 'protocol_mismatch')
      expect(s.connection.getState()).toMatchObject({ supported: [PROTOCOL_VERSION + 1] })
    expect(JSON.stringify(s.connection.getState())).not.toContain(f.token)
    expect(f.jobs.size).toBe(0)
    expect(f.sockets.every((x) => x.closed)).toBe(true)
    s.reconnectNow()
    await Promise.resolve()
    expect(f.requests.at(-1)).toEqual({ attempt: 1, refresh: true })
    s.dispose()
    expect(f.jobs.size).toBe(0)
    expect(f.sockets.every((x) => x.closed)).toBe(true)
  },
)
it('logs malformed handshakes without credentials and ignores late events after disposal', async () => {
  const f = fixture(),
    warnings: unknown[] = []
  const s = createClientSession({
    ...f.options,
    logger: {
      warn(...args) {
        warnings.push(args)
      },
      error() {},
    },
  })
  await Promise.resolve()
  const socket = f.sockets[0]!
  socket.message({ type: 'welcome', session: f.token })
  expect(warnings).toHaveLength(1)
  expect(JSON.stringify(warnings)).not.toContain(f.token)
  expect(s.connection.getState().status).toBe('reconnecting')
  s.dispose()
  socket.open()
  socket.message(welcome)
  socket.handlers.error()
  socket.close()
  expect(s.connection.getState()).toEqual({ status: 'disposed' })
  expect(socket.sent).toHaveLength(0)
  expect(f.jobs.size).toBe(0)
  expect(socket.closed).toBe(true)
})
it.each(['open', 'welcome', 'close', 'error'])(
  'handles %s during socket construction',
  async (event) => {
    const f = fixture()
    const s = createClientSession({
      ...f.options,
      WebSocket(url, handlers) {
        const current = f.options.WebSocket(url, handlers)
        if (event === 'welcome') handlers.message(JSON.stringify(welcome))
        else if (event === 'close') handlers.close(1006, '')
        else if (event === 'error') handlers.error()
        else handlers.open()
        return current
      },
    })
    await Promise.resolve()
    const socket = f.sockets[0]!
    if (event === 'open') {
      expect(socket.sent.map((text) => JSON.parse(text).type)).toEqual(['hello'])
      socket.open()
      expect(socket.sent).toHaveLength(1)
      socket.message(welcome)
    }
    if (event === 'open' || event === 'welcome') {
      s.collection(projectsTopic)
      expect(JSON.parse(socket.sent.at(-1)!).type).toBe('subscribe')
      f.advance(10000)
      expect(s.connection.getState().status).toBe('open')
    } else {
      expect(s.connection.getState().status).toBe('reconnecting')
      expect(socket.closed).toBe(true)
    }
    s.dispose()
    expect(f.jobs.size).toBe(0)
    f.advance(20000)
    await Promise.resolve()
    expect(f.requests).toHaveLength(1)
    expect(s.connection.getState().status).toBe('disposed')
    expect(socket.closed).toBe(true)
  },
)
it('resets the authentication streak on transport failure and welcome', async () => {
  const f = fixture(),
    s = createClientSession(f.options)
  const deny = {
    type: 'error',
    code: 'unauthorized',
    message: 'Denied',
    supported: [PROTOCOL_VERSION],
  }
  await Promise.resolve()
  f.sockets[0]!.message(deny)
  await Promise.resolve()
  f.sockets[1]!.close()
  f.advance(500)
  await Promise.resolve()
  f.sockets[2]!.message(deny)
  await Promise.resolve()
  f.sockets[3]!.message(welcome)
  expect(f.jobs.size).toBe(0)
  f.advance(10000)
  f.sockets[3]!.close()
  expect(s.connection.getState()).toMatchObject({ status: 'reconnecting', attempt: 1 })
  f.advance(250)
  await Promise.resolve()
  f.sockets[4]!.message(deny)
  await Promise.resolve()
  expect(f.sockets).toHaveLength(6)
  s.dispose()
  expect(f.jobs.size).toBe(0)
  expect(f.sockets.every((x) => x.closed)).toBe(true)
})
it('ignores opens and endpoint resolutions from old generations', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<{ token: string; wsUrl: string }>()
  let calls = 0
  const s = createClientSession({
    ...f.options,
    endpoint: (r) => (++calls === 1 ? pending.promise : f.options.endpoint(r)),
  })
  s.reconnectNow()
  await Promise.resolve()
  pending.resolve({ token: 'old', wsUrl: 'ws://old' })
  await Promise.resolve()
  expect(f.sockets).toHaveLength(1)
  const old = f.sockets[0]!
  s.reconnectNow()
  await Promise.resolve()
  old.open()
  expect(old.sent).toHaveLength(0)
  expect(f.sockets[1]!.sent).toHaveLength(0)
  s.dispose()
  expect(f.jobs.size).toBe(0)
  expect(f.sockets.every((x) => x.closed)).toBe(true)
})
it('keeps a disposed session closed while endpoint resolves', async () => {
  const f = fixture(),
    s = createClientSession(f.options)
  s.dispose()
  await Promise.resolve()
  expect(f.sockets).toHaveLength(0)
  expect(f.jobs.size).toBe(0)
})
it('abandons a retry when a connecting subscriber disposes it', async () => {
  const f = fixture(),
    s = createClientSession({
      ...f.options,
      endpoint(r) {
        f.requests.push(r)
        return Promise.reject(Error('Unavailable'))
      },
    })
  await Promise.resolve()
  expect(s.connection.getState().status).toBe('reconnecting')
  s.connection.subscribe((state) => {
    if (state.status === 'connecting') s.dispose()
  })
  f.advance(250)
  await Promise.resolve()
  expect(f.requests).toHaveLength(1)
  expect(f.sockets).toHaveLength(0)
  expect(f.jobs.size).toBe(0)
})
it('accepts a validated welcome and forwards RPC listener failures to the logger', async () => {
  const f = fixture(),
    errors: string[] = [],
    codes: number[] = []
  const s = createClientSession({
    ...f.options,
    endpoint: () => Promise.resolve({ token: '', wsUrl: 'ws://local' }),
    logger: {
      warn() {},
      error(msg) {
        errors.push(msg)
      },
    },
    WebSocket(url, h) {
      const socket = f.options.WebSocket(url, h)
      return {
        send: (text) => socket.send(text),
        close(code, reason) {
          if (code !== undefined) codes.push(code)
          socket.close(code, reason)
        },
      }
    },
  })
  await Promise.resolve()
  const socket = f.sockets[0]!
  socket.message(welcome)
  expect(s.connection.getState().status).toBe('open')
  s.rpc.subscribe(
    projectsTopic,
    {},
    {
      snapshot() {
        throw Error('listener')
      },
      delta() {},
    },
  )
  socket.message({ type: 'snapshot', sub: 1, seq: 0, data: { items: [] } })
  expect(errors).toContain('RPC listener failed')
  const pending = s.dispatch(addProject, { path: '/example' })
  s.dispose()
  await expect(pending).rejects.toMatchObject({ code: 'unavailable' })
  expect(codes).toEqual([1000])
  expect(socket.closed).toBe(true)
  expect(f.jobs.size).toBe(0)
})
