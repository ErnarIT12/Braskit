/// <reference lib="dom" />
import { constants } from 'node:fs'
import { open, readFile, readlink } from 'node:fs/promises'
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

const executable = '/opt/braskit-terminal-fixture/braskit-terminal-fixture'
const terminalPage = 'braskit-terminal://app/index.html'
const workbench = 'braskit://app/index.html'
type Counters = Readonly<{
  picks: number
  modals: number
  modalReturns: number
  abortedModals: number
  uncertain: number
  terminalCreates: number
  closed: number
  released: number
}>
type MainFixture = {
  directory: string
  counts(): Counters
  retryStaleDocument(): Promise<unknown>
}

declare global {
  var braskitCiFixture: MainFixture
}

async function launch(variant: 'ordinary' | 'quarantine' = 'ordinary') {
  // The wrapper runs this test only after verify-installed-fixture.py succeeds under
  // the same credential/capability envelope. Never default to Playwright's unsandboxed launch.
  const env: Record<string, string> = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }
  for (const key of [
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'HOME',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'DBUS_SESSION_BUS_ADDRESS',
    'TMPDIR',
  ]) {
    const value = process.env[key]
    if (value) env[key] = value
  }
  return _electron.launch({
    executablePath: executable,
    chromiumSandbox: true,
    bypassCSP: false,
    env,
    args: variant === 'quarantine' ? ['--braskit-terminal-fixture-quarantine'] : [],
  })
}

async function counters(app: ElectronApplication): Promise<Counters> {
  return app.evaluate(() => globalThis.braskitCiFixture.counts())
}

async function chooseSyntheticFolder(app: ElectronApplication) {
  await app.evaluate(({ dialog }) => {
    // Deliberate fixture chooser adapter: no secret or arbitrary foreground selection.
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [globalThis.braskitCiFixture.directory],
    })
  })
}

async function chooseConsent(app: ElectronApplication, approve: boolean) {
  await app.evaluate(({ dialog }, approved) => {
    // The deterministic branch fakes a native reply, not Chromium's modal implementation.
    dialog.showMessageBox = async () => ({ response: approved ? 1 : 0, checkboxChecked: false })
  }, approve)
}

async function zoom(app: ElectronApplication, factor: number) {
  await app.evaluate(({ BrowserWindow }, next) => {
    const target = BrowserWindow.getAllWindows().find(
      (window) => window.webContents.getURL() === 'braskit-terminal://app/index.html',
    )
    if (!target) throw new Error('Dedicated terminal window missing')
    target.webContents.setZoomFactor(next)
  }, factor)
}

async function openReporter(app: ElectronApplication) {
  const page = await app.firstWindow()
  await chooseSyntheticFolder(app)
  await chooseConsent(app, true)
  await page.bringToFront()
  const terminal = app.waitForEvent('window')
  await page.getByRole('button', { name: 'Local Terminal' }).click()
  const view = await terminal
  await view.waitForURL(terminalPage)
  await expect(view.locator('#terminal-state')).toHaveText('Local shell connected.')
  return { page, view }
}

test('cancel, wrong epoch, and a genuine native messagebox aborted when the owner reloads', async () => {
  const app = await launch()
  try {
    const page = await app.firstWindow()
    await chooseSyntheticFolder(app)
    await chooseConsent(app, false)
    await page.getByRole('button', { name: 'Local Terminal' }).click()
    await expect(page.locator('#status')).toHaveText('declined')
    await page.reload()
    await expect(page).toHaveURL(workbench)
    await expect
      .poll(() => app.evaluate(() => globalThis.braskitCiFixture.retryStaleDocument()))
      .toBe('unavailable')
    expect(await counters(app)).toMatchObject({ terminalCreates: 0, modals: 1, picks: 1 })
  } finally {
    await app.close()
  }

  // Separate app, only its folder picker is stubbed. The real native MessageBox attaches
  // to the fixture window and must be cancelled by the production AbortSignal on reload.
  const native = await launch()
  try {
    const page = await native.firstWindow()
    await chooseSyntheticFolder(native)
    await page.getByRole('button', { name: 'Local Terminal' }).click({ noWaitAfter: true })
    await expect.poll(async () => (await counters(native)).modals).toBe(1)
    await native.evaluate(({ BrowserWindow }) => {
      const target = BrowserWindow.getAllWindows().find(
        (window) => window.webContents.getURL() === 'braskit://app/index.html',
      )
      if (!target) throw new Error('Fixture Workbench missing')
      target.webContents.reload()
    })
    await expect(page).toHaveURL(workbench)
    await expect.poll(async () => (await counters(native)).abortedModals).toBe(1)
    await expect
      .poll(() => native.evaluate(() => globalThis.braskitCiFixture.retryStaleDocument()))
      .toBe('unavailable')
    expect(await counters(native)).toMatchObject({ terminalCreates: 0, modals: 1, modalReturns: 1 })
  } finally {
    await native.close()
  }
})

async function checkStyles(view: Page, theme: 'light' | 'dark') {
  await view.emulateMedia({ colorScheme: theme })
  await expect(view.locator('#terminal-output')).toHaveCSS(
    'background-color',
    theme === 'dark' ? 'rgb(23, 24, 27)' : 'rgb(241, 241, 238)',
  )
  await expect
    .poll(() =>
      view.locator('.xterm-rows').evaluate((rows) => {
        const row = rows.firstElementChild
        return (
          !!row &&
          row.getBoundingClientRect().height > 4 &&
          rows.getBoundingClientRect().width > 150
        )
      }),
    )
    .toBe(true)
  await expect.poll(() => view.locator('.xterm-rows .xterm-fg-1').count()).toBeGreaterThan(0)
}

test('real bundled fixture xterm grid, theme, manual keys, blocked input and enforced CSP', async () => {
  const app = await launch()
  try {
    // OSC 52 is emitted at reporter startup; set the sentinel before opening.
    await app.evaluate(({ clipboard }) => clipboard.writeText('OSC_FIXTURE_SENTINEL'))
    const { page, view } = await openReporter(app)
    await expect(view.locator('.xterm-rows')).toContainText(/BK_PID:[1-9]\d*:END/)
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe('OSC_FIXTURE_SENTINEL')
    await expect(view).toHaveTitle('Braskit Terminal')
    await expect(view.locator('#terminal-project')).toHaveText('QA reporter project')
    await expect(view.locator('#terminal-keyboard')).toHaveAttribute(
      'aria-describedby',
      /terminal-key-help terminal-ime/,
    )
    await expect(view.locator('#terminal-key-help')).toContainText('Shift+Tab')
    await expect(view.locator('#terminal-ime')).toContainText('not supported')
    for (const factor of [1, 2]) {
      await zoom(app, factor)
      for (const theme of ['light', 'dark'] as const) await checkStyles(view, theme)
    }
    await zoom(app, 1)
    const fields = await app.evaluate(({ BrowserWindow }) => {
      return BrowserWindow.getAllWindows().map((window) => ({
        url: window.webContents.getURL(),
        title: window.getTitle(),
        sandbox: window.webContents.getLastWebPreferences().sandbox,
        contextIsolation: window.webContents.getLastWebPreferences().contextIsolation,
        pid: window.webContents.getOSProcessId(),
      }))
    })
    expect(fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ url: workbench, sandbox: true, contextIsolation: true }),
        expect.objectContaining({
          url: terminalPage,
          title: 'Braskit Terminal',
          sandbox: true,
          contextIsolation: true,
        }),
      ]),
    )
    expect(
      await view.evaluate(() => typeof (window as Window & { require?: unknown }).require),
    ).toBe('undefined')

    const keyboard = view.locator('#terminal-keyboard')
    await keyboard.focus()
    await keyboard.press('Shift+Tab')
    await expect(keyboard).not.toBeFocused()
    await keyboard.focus()
    // An untrusted synthetic composition/paste cannot enqueue bytes.
    await keyboard.evaluate((element) => {
      element.dispatchEvent(new CompositionEvent('compositionend', { data: 'INJECTED' }))
      for (const inputType of ['insertFromPaste', 'insertCompositionText']) {
        element.dispatchEvent(
          new InputEvent('beforeinput', { inputType, data: 'INJECTED', cancelable: true }),
        )
      }
    })
    // Chromium composition acceptance uses a real browser input path, not JS-only
    // dispatched events. This probe is intentionally allowed to fail: a platform commit
    // that turns into insertText must not silently clear the IME acceptance gate.
    const cdp = await view.context().newCDPSession(view)
    await cdp.send('Input.imeSetComposition', {
      text: 'IME_TEST',
      selectionStart: 8,
      selectionEnd: 8,
    })
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
    await cdp.detach()
    // Also drive a real platform Ctrl+V shortcut into a native clipboard containing only test text.
    await app.evaluate(({ clipboard }) => clipboard.writeText('INJECTED'))
    await keyboard.press('Control+V')
    await keyboard.pressSequentially('PING')
    await keyboard.press('Enter')
    await expect(view.locator('.xterm-rows')).toContainText('BRASKIT_FIXTURE_PONG')
    await expect(view.locator('.xterm-rows')).not.toContainText('BRASKIT_FIXTURE_OTHER_INPUT')

    const policy = await view.evaluate(async () => {
      const node = document.createElement('i')
      document.body.append(node)
      node.setAttribute('style', 'position: fixed')
      const script = document.createElement('script')
      script.textContent = 'document.body.dataset.fixtureInlineScript="allowed"'
      document.body.append(script)
      const blockedAsset = await fetch('braskit-terminal://app/not-an-asset').then(
        () => false,
        () => true,
      )
      return {
        inlineAttribute: getComputedStyle(node).position,
        inlineScript: document.body.dataset.fixtureInlineScript,
        blockedAsset,
      }
    })
    expect(policy).toEqual({
      inlineAttribute: 'static',
      inlineScript: undefined,
      blockedAsset: true,
    })
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('INJECTED')
    // Top-level owner reload is a real invalidation; normal fixture worker and PTY retire.
    const closed = view.waitForEvent('close')
    await page.reload()
    await closed
    expect(await counters(app)).toMatchObject({ terminalCreates: 1, closed: 1, uncertain: 0 })
  } finally {
    await app.close()
  }
})

test('a real staged window with injected setup/cleanup failure quarantines the session', async () => {
  const app = await launch('quarantine')
  try {
    const page = await app.firstWindow()
    await chooseSyntheticFolder(app)
    await chooseConsent(app, true)
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.getByRole('button', { name: 'Local Terminal' }).click()
      await expect(page.locator('#status')).toHaveText('unavailable')
    }
    expect(await counters(app)).toMatchObject({
      picks: 1,
      modals: 1,
      terminalCreates: 1,
      closed: 1,
      uncertain: 1,
    })
  } finally {
    await app.close()
  }
})

// PID came from the exact fixed reporter's PTY. Pin its proc directory while it
// is alive, verify our synthetic cwd and installed executable, and never signal a PID.
// A zombie still has status; only disappearance from the pinned handle counts here.
async function pinReporter(app: ElectronApplication, view: Page) {
  const rows = view.locator('.xterm-rows')
  await expect(rows).toContainText(/BK_PID:[1-9]\d*:END/)
  const pid = Number(/BK_PID:([1-9]\d*):END/.exec(await rows.innerText())?.[1])
  expect(Number.isSafeInteger(pid) && pid > 1).toBe(true)
  const directory = await app.evaluate(() => globalThis.braskitCiFixture.directory)
  const proc = await open(
    '/proc/' + pid,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  )
  const path = '/proc/self/fd/' + proc.fd
  try {
    expect(await readlink(path + '/exe')).toBe(
      '/opt/braskit-terminal-fixture/resources/terminal/braskit-pty-reporter',
    )
    expect(await readlink(path + '/cwd')).toBe(directory)
    return {
      close: () => proc.close(),
      reaped: async () => {
        await expect
          .poll(
            async () => {
              try {
                await readFile(path + '/status', 'utf8')
                return false
              } catch (error) {
                if (
                  error instanceof Error &&
                  'code' in error &&
                  (error.code === 'ENOENT' || error.code === 'ESRCH')
                )
                  return true
                throw error
              }
            },
            { timeout: 7_000 },
          )
          .toBe(true)
      },
    }
  } catch (error) {
    await proc.close()
    throw error
  }
}

// Test both sandboxed documents from an ordinary parent. An inherited seccomp
// profile alone is not proof. Missing/hidden kernel fields are a HOLD, not a skip.
async function requireRendererSandbox(app: ElectronApplication) {
  const windows = () =>
    app.evaluate(({ BrowserWindow }) => ({
      main: process.pid,
      views: BrowserWindow.getAllWindows()
        .map((w) => ({ url: w.webContents.getURL(), pid: w.webContents.getOSProcessId() }))
        .sort((a, b) => a.url.localeCompare(b.url)),
    }))
  const before = await windows()
  expect(before.views.map((w) => w.url).sort()).toEqual([terminalPage, workbench].sort())
  expect(new Set([before.main, ...before.views.map((w) => w.pid)]).size).toBe(3)
  const status = async (pid: number) => {
    expect(Number.isSafeInteger(pid) && pid > 1).toBe(true)
    const text = await readFile('/proc/' + pid + '/status', 'utf8')
    function field(key: string) {
      const match = text.match(new RegExp('^' + key + ':[ \\t]*(.+)$', 'm'))
      if (!match?.[1]) throw new Error('Kernel sandbox evidence unavailable: ' + key)
      return match[1].trim()
    }
    const ns = field('NSpid').split(/\s+/).map(Number)
    const filters = Number(field('Seccomp_filters'))
    expect(ns[0]).toBe(pid)
    expect(ns.every((n) => Number.isSafeInteger(n) && n > 0)).toBe(true)
    expect(Number.isSafeInteger(filters) && filters >= 0).toBe(true)
    return {
      ns,
      filters,
      seccomp: field('Seccomp'),
      nnp: field('NoNewPrivs'),
      caps: field('CapEff'),
    }
  }
  const parent = await status(before.main)
  for (const view of before.views) {
    const child = await status(view.pid)
    expect(child.ns.length).toBeGreaterThan(parent.ns.length)
    expect(child.filters).toBeGreaterThan(parent.filters)
    expect(child.seccomp).toBe('2')
    expect(child.nnp).toBe('1')
    expect(child.caps).toMatch(/^0+$/)
  }
  expect(await windows()).toEqual(before)
}

async function sampleSize(app: ElectronApplication, view: Page, large: boolean) {
  const width = large ? 850 : 560
  const height = large ? 490 : 330
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const w = BrowserWindow.getAllWindows().find(
        (x) => x.webContents.getURL() === 'braskit-terminal://app/index.html',
      )
      if (!w) throw new Error('Expected the owned Terminal window')
      w.setContentSize(size.width, size.height)
    },
    { width, height },
  )
  await expect.poll(() => view.evaluate(() => window.innerWidth)).toBe(width)
  const wanted = await view.locator('#terminal-output').evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx) throw new Error('Missing text metrics')
    ctx.font = '14px ui-monospace, monospace'
    return [
      Math.max(2, Math.min(300, Math.floor((el.clientWidth - 16) / ctx.measureText('M').width))),
      Math.max(2, Math.min(120, Math.floor((el.clientHeight - 16) / 17))),
    ]
  })
  const digit = large ? '2' : '1'
  const mark = 'BK_S' + digit + ':'
  const keyboard = view.locator('#terminal-keyboard')
  await expect
    .poll(
      async () => {
        await keyboard.pressSequentially('SIZE' + digit)
        await keyboard.press('Enter')
        return Array.from(
          (await view.locator('.xterm-rows').innerText()).matchAll(
            new RegExp(mark + '(\\d+,\\d+):END', 'g'),
          ),
        ).at(-1)?.[1]
      },
      { timeout: 5_000 },
    )
    .toBe(wanted.join(','))
  return wanted.join(',')
}

test('ordinary packaged fixed reporter: Unicode, native size, SIGINT, reaped process and reopen', async () => {
  const app = await launch()
  try {
    for (const round of [1, 2]) {
      const { page, view } = await openReporter(app)
      const pin = await pinReporter(app, view)
      try {
        if (round === 1) {
          await requireRendererSandbox(app)
          const keyboard = view.locator('#terminal-keyboard')
          await keyboard.focus()
          // Browser text insertion, not OS IME or paste. Only an exact UTF-8 match
          // in the reporter prints the distinct success label; local tty echo cannot.
          await view.keyboard.insertText('UTF:é水')
          await keyboard.press('Enter')
          await expect(view.locator('.xterm-rows')).toContainText('BK_UTF8_OK:é水')
          const small = await sampleSize(app, view, false)
          const large = await sampleSize(app, view, true)
          expect(large).not.toBe(small)
          await keyboard.press('Control+c')
          await expect(view.locator('.xterm-rows')).toContainText('BK_INT_OK')
        }
        await view.locator('#terminal-keyboard').pressSequentially('PING')
        await view.locator('#terminal-keyboard').press('Enter')
        await expect(view.locator('.xterm-rows')).toContainText('BRASKIT_FIXTURE_PONG')
        const closed = view.waitForEvent('close')
        if (round === 1) {
          await app.evaluate(({ BrowserWindow }) => {
            const w = BrowserWindow.getAllWindows().find(
              (x) => x.webContents.getURL() === 'braskit-terminal://app/index.html',
            )
            if (!w) throw new Error('No native Terminal window to close')
            w.close()
          })
        } else await page.reload()
        await closed
        await pin.reaped()
        await expect
          .poll(() => counters(app))
          .toMatchObject({
            picks: round,
            modals: round,
            modalReturns: round,
            terminalCreates: round,
            closed: round,
            released: round,
            uncertain: 0,
          })
      } finally {
        await pin.close()
      }
    }
  } finally {
    await app.close()
  }
})
