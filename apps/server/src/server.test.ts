import { afterEach, expect, test } from 'vitest'
import { startServer, type RunningServer, type StartServerOptions } from './server.ts'
const servers: RunningServer[] = []
async function start(options: Partial<StartServerOptions> = {}) {
  const server = await startServer({ version: '0.0.0', ...options })
  servers.push(server)
  return server
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})
test('serves health on loopback', async () => {
  const server = await start()
  expect(server.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  const response = await fetch(server.httpUrl + '/health')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    ok: true,
    name: 'braskit-server',
    version: '0.0.0',
    protocol: 1,
  })
})
test('refuses non-loopback hosts', async () => {
  await expect(start({ host: '0.0.0.0' })).rejects.toThrow(
    'Refusing to listen on non-loopback host: 0.0.0.0',
  )
})
test('reports a busy port', async () => {
  const server = await start()
  await expect(start({ port: server.port })).rejects.toMatchObject({ code: 'EADDRINUSE' })
})
