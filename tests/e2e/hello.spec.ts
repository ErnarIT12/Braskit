import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import { _electron as electron, expect, test } from '@playwright/test'

// Outside Electron, the "electron" package exports the path of its executable.
const electronBinary = createRequire(import.meta.url)('electron') as string
const desktopMain = fileURLToPath(new URL('../../apps/desktop/out/main/index.js', import.meta.url))

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const settle = (open: boolean) => {
      socket.destroy()
      resolve(open)
    }
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

test('desktop window connects to its bundled server and cleans up on exit', async () => {
  const app = await electron.launch({
    executablePath: electronBinary,
    args: [desktopMain],
    env: { ...process.env, BRASKIT_WEB_URL: '' },
  })
  let closed = false
  try {
    const window = await app.firstWindow()
    await expect(window.getByTestId('connection-status')).toHaveText('Connected', {
      timeout: 20_000,
    })
    await expect(window.getByTestId('server-info')).toHaveText('braskit-server 0.0.0 · protocol 1')
    const port = Number(new URL(new URL(window.url()).searchParams.get('server') ?? '').port)
    expect(await isPortOpen(port)).toBe(true)
    await app.close()
    closed = true
    await expect.poll(() => isPortOpen(port), { timeout: 5_000 }).toBe(false)
  } finally {
    // A failed assertion must not leave the application running.
    if (!closed) await app.close()
  }
})
