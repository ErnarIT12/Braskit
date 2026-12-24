import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { _electron, expect, test, type ElectronApplication } from '@playwright/test'
import { CONNECTED } from './support.ts'

async function verifyProcesses(app: ElectronApplication, stage: string, home: string) {
  const report = () =>
    app.evaluate(({ app, BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows()
      const first = windows[0]
      if (!first || windows.length !== 1) throw Error('Expected one desktop window')
      return {
        packaged: app.isPackaged,
        main: process.pid,
        renderer: first.webContents.getOSProcessId(),
        sandboxOff: [
          'no-sandbox',
          'disable-sandbox',
          'disable-namespace-sandbox',
          'disable-seccomp-filter-sandbox',
        ].some((flag) => app.commandLine.hasSwitch(flag)),
      }
    })
  const first = await report()
  expect(first.packaged).toBe(true)
  expect((await readlink('/proc/' + first.main + '/exe')) === join(stage, 'Braskit')).toBe(true)
  expect(first.sandboxOff).toBe(false)
  const status = async (pid: number) => {
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true)
    const body = await readFile('/proc/' + pid + '/status', 'utf8')
    const field = (key: string) => {
      const match = new RegExp('^' + key + ':\\s*([^\\n]+)$', 'm').exec(body)
      if (!match?.[1]) throw Error('Missing kernel field: ' + key)
      return match[1].trim()
    }
    const ns = field('NSpid').split(/\s+/).map(Number)
    const filters = Number(field('Seccomp_filters'))
    expect(ns.every((n) => Number.isSafeInteger(n) && n > 0)).toBe(true)
    expect(Number.isSafeInteger(filters) && filters >= 0).toBe(true)
    return {
      depth: ns.length,
      filters,
      seccomp: field('Seccomp'),
      nnp: field('NoNewPrivs'),
      caps: field('CapEff'),
      ppid: Number(field('PPid')),
    }
  }
  const main = await status(first.main),
    render = await status(first.renderer)
  expect(main.caps).toMatch(/^0+$/)
  expect(render.caps).toMatch(/^0+$/)
  expect(render.depth).toBeGreaterThan(main.depth)
  expect(render.filters).toBeGreaterThan(main.filters)
  expect(render.nnp).toBe('1')
  expect(render.seccomp).toBe('2')
  // Read only the private test server's PID. Never include its token, cmdline or paths in diagnostics.
  let pid: unknown
  try {
    const value: unknown = JSON.parse(await readFile(join(home, 'server.json'), 'utf8'))
    if (value && typeof value === 'object' && 'pid' in value) pid = value.pid
  } catch {
    throw Error('No valid test server manifest')
  }
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0)
    throw Error('No local server PID')
  expect((await status(pid)).ppid === first.main).toBe(true)
  expect((await readlink('/proc/' + pid + '/exe')) === join(stage, 'resources/runtime/node')).toBe(
    true,
  )
  const args = (await readFile('/proc/' + pid + '/cmdline', 'utf8')).split('\0')
  expect(args[1] === join(stage, 'resources/server/main.mjs')).toBe(true)
  expect(await report()).toEqual(first)
}

test('ordinary packaged Linux workbench uses its bundled server, edits a private draft and restores project tabs', async () => {
  const staged = process.env.BRASKIT_STAGED_LINUX ?? ''
  const display = process.env.DISPLAY ?? ''
  const uid = process.getuid?.(),
    gid = process.getgid?.()
  if (
    !staged ||
    !isAbsolute(staged) ||
    process.platform !== 'linux' ||
    process.arch !== 'x64' ||
    !uid ||
    !gid ||
    process.geteuid?.() !== uid ||
    process.getegid?.() !== gid
  )
    throw Error('Expected the private Linux x64 stage and an ordinary user')
  if (!display) throw Error('Expected a headless X display')
  const fresh = await mkdtemp(join(tmpdir(), 'braskit-linux-package-'))
  const home = join(fresh, 'braskit-home'),
    sysHome = join(fresh, 'user-home'),
    run = join(fresh, 'run')
  const alpha = 'Project Alpha',
    beta = 'Project Beta'
  let app: ElectronApplication | undefined
  const checkpoint = (stage: string) => console.log('BRASKIT-LINUX-SMOKE/' + stage)
  async function start(attempt: 'first' | 'restart') {
    checkpoint(attempt + '-launch')
    const instance = await _electron.launch({
      executablePath: join(staged, 'Braskit'),
      cwd: fresh,
      args: ['--lang=en-US'],
      chromiumSandbox: true,
      env: {
        DISPLAY: display,
        ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}),
        LANG: 'C.UTF-8',
        HOME: sysHome,
        XDG_RUNTIME_DIR: run,
        TMPDIR: join(fresh, 'tmp'),
        PATH: join(fresh, 'no installed tools'),
        BRASKIT_NODE: join(fresh, 'must-not-run'),
        BRASKIT_WEB_URL: 'http://127.0.0.1:1',
        BRASKIT_HOME: home,
        BRASKIT_USER_DATA_DIR: join(fresh, 'profile'),
      },
    })
    app = instance
    checkpoint(attempt + '-attached')
    const page = await instance.firstWindow()
    await expect(page).toHaveURL('braskit://app/index.html')
    await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
    await verifyProcesses(instance, staged, home)
    checkpoint(attempt + '-verified')
    // Packaging the ordinary workbench must not expose experimental OS capabilities.
    expect(
      await page.evaluate(() => {
        const bridge: unknown = Reflect.get(globalThis, 'braskit')
        return (
          typeof bridge === 'object' &&
          bridge !== null &&
          'dialog' in bridge &&
          !('terminal' in bridge) &&
          !('explorer' in bridge) &&
          !('folderSnapshot' in bridge)
        )
      }),
    ).toBe(true)
    await expect(
      page.getByRole('button', { name: /^(?:terminal|project explorer|folder snapshot)$/i }),
    ).toHaveCount(0)
    const project = page.getByRole('combobox', { name: 'Workbench project' })
    const tools = page.getByRole('navigation', { name: 'Workbench tools' })
    return {
      instance,
      page,
      project,
      tools,
      tab: (name: string) => page.locator('.dv-tab').filter({ hasText: name }),
    }
  }
  try {
    for (const path of [sysHome, run, join(fresh, 'tmp'), join(fresh, alpha), join(fresh, beta)])
      await mkdir(path, { mode: 0o700 })
    const { instance, page, project, tools, tab } = await start('first')
    for (const label of [alpha, beta]) {
      await instance.evaluate(
        ({ dialog }, folder) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
        },
        join(fresh, label),
      )
      await page
        .getByTestId('panel-projects')
        .getByRole('button', { name: 'Add project…' })
        .first()
        .click()
      await expect(project.getByRole('option', { name: label, exact: true })).toBeEnabled()
    }
    await project.selectOption({ label: alpha })
    await expect(page.getByTestId('panel-welcome')).toBeVisible()
    await tools.getByRole('button', { name: 'Local file' }).click()
    const file = join(fresh, 'sample.txt'),
      panel = page.getByTestId('panel-local-file')
    await writeFile(file, 'original text')
    const chooser = page.waitForEvent('filechooser')
    await panel.getByLabel('Choose local text files').click()
    await (await chooser).setFiles(file)
    const draft = panel.getByRole('textbox', { name: 'Local draft' })
    await expect(draft).toHaveValue('original text')
    await draft.fill('edited only in this panel')
    await panel.getByRole('button', { name: 'Compare draft' }).click()
    await expect(panel.getByTestId('local-file-diff')).toContainText('edited only in this panel')
    expect(await readFile(file, 'utf8')).toBe('original text')
    await project.selectOption({ label: beta })
    await expect(tab('Local file')).toHaveCount(0)
    await tools.getByRole('button', { name: 'Settings' }).click()
    await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible()
    await project.selectOption({ label: alpha })
    await expect(tab('Local file')).toBeVisible()
    await expect(tab('Settings')).toHaveCount(0)
    await expect(panel.getByRole('textbox', { name: 'Local draft' })).toHaveCount(0)
    await instance.close()
    app = undefined
    const reopened = await start('restart')
    await expect(reopened.project).toHaveValue('')
    await expect(reopened.page.getByTestId('panel-welcome')).toBeVisible()
    await reopened.project.selectOption({ label: beta })
    await expect(reopened.tab('Settings')).toBeVisible()
    await expect(reopened.tab('Local file')).toHaveCount(0)
    await reopened.project.selectOption({ label: alpha })
    await expect(reopened.tab('Local file')).toBeVisible()
    await expect(reopened.tab('Settings')).toHaveCount(0)
    await expect(reopened.page.getByRole('textbox', { name: 'Local draft' })).toHaveCount(0)
  } finally {
    try {
      await app?.close()
    } finally {
      await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
    }
  }
  checkpoint('completed')
})
