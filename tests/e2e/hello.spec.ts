import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'

// Outside Electron, the "electron" package exports the path of its executable.
const electronBinary = createRequire(import.meta.url)('electron') as string
const desktopMain = fileURLToPath(new URL('../../apps/desktop/out/main/index.js', import.meta.url))
const serverMain = fileURLToPath(new URL('../../apps/server/src/main.ts', import.meta.url))

// The part of the page these tests use. They are compiled without the DOM types.
type PageGlobals = {
  open(url: string, target: string, features: string): unknown
  braskit: { storage: { set(key: string, value: unknown): Promise<void> } }
}

// A profile of its own also keeps the single-instance lock apart from a running Braskit.
function launchDesktop(home: string, userData: string): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: electronBinary,
    args: [desktopMain],
    env: {
      ...process.env,
      BRASKIT_HOME: home,
      BRASKIT_USER_DATA_DIR: userData,
      BRASKIT_WEB_URL: '',
    },
  })
}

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

test('desktop window connects through its bridge and cleans up on exit', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'braskit-e2e-'))
  const home = join(temporary, 'home')
  // Does not exist yet: the app has to create it.
  const userData = join(temporary, 'user-data')
  const serverInfo = join(home, 'server.json')
  const app = await launchDesktop(home, userData)
  let closed = false
  try {
    const page = await app.firstWindow()
    // Also shows that the permission handlers let the page reach the loopback WebSocket.
    const connected = page.locator('section[data-state="connected"]')
    await expect(connected).toBeVisible({ timeout: 20_000 })
    // Neither the server address nor the token is part of the page URL.
    expect(page.url()).toBe('braskit://app/index.html')
    await page.reload()
    await expect(connected).toBeVisible()
    expect(
      await page.evaluate(() =>
        ['braskit', 'require', 'process'].map((name) => name in globalThis),
      ),
    ).toEqual([true, false, false])
    expect(
      await app.evaluate(({ app }) => [app.getPath('userData'), app.getPath('sessionData')]),
    ).toEqual([userData, userData])
    await page.evaluate(() =>
      (globalThis as unknown as PageGlobals).braskit.storage.set('e2e', { kept: true }),
    )
    expect(await readFile(join(userData, 'client-state', 'e2e.json'), 'utf8')).toBe('{"kept":true}')

    expect(
      await page.evaluate(
        () => (globalThis as unknown as PageGlobals).open('/index.html', '', 'popup') === null,
      ),
    ).toBe(true)
    // A position from a monitor that is not there.
    const [popout] = await Promise.all([
      app.waitForEvent('window'),
      page.evaluate(() => {
        const features = 'popup,left=30000,top=30000,width=400,height=300'
        ;(globalThis as unknown as PageGlobals).open('/popout.html', '', features)
      }),
    ])
    const geometry = await app.evaluate(({ BrowserWindow, screen }) => {
      const windows = BrowserWindow.getAllWindows()
      const child = windows.find((window) => window.getParentWindow())
      const main = windows.find((window) => window !== child)
      return {
        windows: windows.length,
        childOfMain: !!child && child.getParentWindow()?.id === main?.id,
        contentSize: child?.getContentSize(),
        bounds: child?.getBounds(),
        workAreas: screen.getAllDisplays().map((display) => display.workArea),
      }
    })
    expect(geometry).toMatchObject({ windows: 2, childOfMain: true, contentSize: [400, 300] })
    const bounds = geometry.bounds!
    const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
    const onScreen = geometry.workAreas.some(
      (area) =>
        centre.x >= area.x &&
        centre.x < area.x + area.width &&
        centre.y >= area.y &&
        centre.y < area.y + area.height,
    )
    expect(onScreen, JSON.stringify(geometry)).toBe(true)
    expect(await popout.evaluate(() => 'braskit' in globalThis)).toBe(false)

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

test('desktop app uses a running server and leaves it running on exit', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'braskit-e2e-'))
  const home = join(temporary, 'home')
  // A server the app did not start. It exits when its stdin closes.
  const server = spawn(
    process.execPath,
    [serverMain, 'serve', '--port', '0', '--home', home, '--lifeline', 'stdin'],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const serverExited = once(server, 'exit')
  let hung: (() => void) | undefined
  try {
    // The ready line comes after server.json is written.
    await once(createInterface({ input: server.stdout }), 'line')
    const app = await launchDesktop(home, join(temporary, 'user-data'))
    // On Windows, app.process() is a shell in between, and killing it would leave the app.
    const pid = await app.evaluate(() => process.pid)
    const launched: ChildProcess = app.process()
    hung = () => {
      if (launched.exitCode === null) process.kill(pid)
    }
    const page = await app.firstWindow()
    await expect(page.locator('section[data-state="connected"]')).toBeVisible({ timeout: 20_000 })
    // Not awaited: an app that fails to quit would hang here instead of failing the test.
    void app.close().catch(() => {})
    await expect.poll(() => launched.exitCode, { timeout: 10_000 }).toBe(0)
    expect(server.exitCode).toBeNull()
    // A server of its own would have replaced the file and removed it on exit.
    const info = JSON.parse(await readFile(join(home, 'server.json'), 'utf8')) as { pid: number }
    expect(info.pid).toBe(server.pid)
  } finally {
    hung?.()
    server.stdin.end()
    await serverExited
    await rm(temporary, { recursive: true, force: true, maxRetries: 10 })
  }
})
