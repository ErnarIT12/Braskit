import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  const temporary = await mkdtemp(join(tmpdir(), 'braskit-e2e-'))
  const home = join(temporary, 'home')
  const serverInfo = join(home, 'server.json')
  const app = await electron.launch({
    executablePath: electronBinary,
    // A profile of its own also keeps the single-instance lock apart from a running Braskit.
    args: [desktopMain, `--user-data-dir=${join(temporary, 'profile')}`],
    env: { ...process.env, BRASKIT_HOME: home, BRASKIT_WEB_URL: '' },
  })
  let closed = false
  try {
    const window = await app.firstWindow()
    const connected = window.locator('section[data-state="connected"]')
    await expect(connected).toBeVisible({ timeout: 20_000 })
    expect(window.url()).toMatch(/^braskit:\/\/app\//)
    // The token has left the address bar, and a reload still finds it.
    expect(window.url()).not.toContain('token')
    await window.reload()
    await expect(connected).toBeVisible()
    const { port } = JSON.parse(await readFile(serverInfo, 'utf8')) as { port: number }
    expect(await isPortOpen(port)).toBe(true)
    await app.close()
    closed = true
    await expect.poll(() => isPortOpen(port), { timeout: 5_000 }).toBe(false)
    // Only a graceful shutdown removes the file.
    expect(existsSync(serverInfo)).toBe(false)
  } finally {
    // A failed assertion must not leave the application running.
    if (!closed) await app.close()
    await rm(temporary, { recursive: true, force: true, maxRetries: 10 })
  }
})
