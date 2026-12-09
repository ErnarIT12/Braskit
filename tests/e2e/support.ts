import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import { _electron as electron, type ElectronApplication } from '@playwright/test'

// Outside Electron, the "electron" package exports the path of its executable.
const electronBinary = createRequire(import.meta.url)('electron') as string
const desktopMain = fileURLToPath(new URL('../../apps/desktop/out/main/index.js', import.meta.url))

// The status bar says what state the connection is in; no text is compared, as it is translated.
export const CONNECTED = '[data-testid="connection-status"][data-status="open"]'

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
