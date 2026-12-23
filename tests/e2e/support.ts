import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test'

// Outside Electron, the "electron" package exports the path of its executable.
const electronBinary = createRequire(import.meta.url)('electron') as string
const desktopMain = fileURLToPath(new URL('../../apps/desktop/out/main/index.js', import.meta.url))

// The status bar says what state the connection is in; no text is compared, as it is translated.
export const CONNECTED = '[data-testid="connection-status"][data-status="open"]'

export async function expectTerminalUnavailable(page: Page): Promise<void> {
  const tools = page.getByRole('navigation', { name: 'Workbench tools' })
  await expect(tools.getByRole('button', { name: 'Projects', exact: true })).toBeVisible()
  await expect(tools.getByRole('button', { name: /terminal/i })).toHaveCount(0)
  expect(
    await page.evaluate(() => {
      const bridge: unknown = Reflect.get(globalThis, 'braskit')
      return (
        bridge !== null &&
        typeof bridge === 'object' &&
        'connection' in bridge &&
        typeof bridge.connection === 'function' &&
        !('terminal' in bridge)
      )
    }),
  ).toBe(true)
}

// A profile of its own also keeps the single-instance lock apart from a running Braskit.
export function launchDesktop(home: string, userData: string): Promise<ElectronApplication> {
  return electron.launch({
    executablePath: electronBinary,
    args: [desktopMain],
    env: {
      ...process.env,
      BRASKIT_HOME: home,
      BRASKIT_USER_DATA_DIR: userData,
      BRASKIT_WEB_URL: '',
      // A test must never use an operator's separately billed provider, including on fallback.
      BRASKIT_REVIEW_API_KEY: '',
      BRASKIT_REVIEW_MODEL: '',
    },
  })
}

export function isPortOpen(port: number): Promise<boolean> {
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

// Chromium reports this once a popout window has closed. It is harmless, and nothing else is let by.
const HARMLESS = 'ResizeObserver loop completed with undelivered notifications.'

/** Temporary data folders that outlive restarts of the app, and everything that ran on them. */
export function createRun() {
  const apps: ElectronApplication[] = []
  const errors: string[] = []
  let temporary: string | undefined
  const watch = (page: Page) => {
    page.on('console', (message) => {
      if (message.type() === 'error' && message.text() !== HARMLESS) errors.push(message.text())
    })
    page.on('pageerror', (error) => {
      if (error.message !== HARMLESS) errors.push(error.message)
    })
  }
  const run = {
    home: '',
    userData: '',
    clientState: '',
    layoutFile: '',
    errors,
    async init() {
      temporary = await mkdtemp(join(tmpdir(), 'braskit-e2e-'))
      run.home = join(temporary, 'home')
      run.userData = join(temporary, 'user-data')
      run.clientState = join(run.userData, 'client-state')
      run.layoutFile = join(run.clientState, 'layout.main.json')
    },
    /** Starts the app and waits until it is connected. */
    async launch(): Promise<{ app: ElectronApplication; page: Page }> {
      const app = await launchDesktop(run.home, run.userData)
      apps.push(app)
      app.on('window', watch)
      const page = await app.firstWindow()
      watch(page)
      await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 20_000 })
      return { app, page }
    },
    /** The text of the saved layout, or undefined while there is none. */
    async layoutText(): Promise<string | undefined> {
      return readFile(run.layoutFile, 'utf8').catch(() => undefined)
    },
    async dispose() {
      // A failed assertion must not leave the application running.
      await Promise.all(apps.map((app) => app.close().catch(() => {})))
      if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 10 })
    },
  }
  return run
}
