import { execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, expect, test } from '@playwright/test'
import type { WebContents } from 'electron'
import { launchAgentFixture } from './agent-server.ts'
import { exercisePackagedGitHub } from './packaged-github.ts'
import { exercisePackagedOpenDraftSearch } from './packaged-open-draft-search.ts'
import { exercisePackagedNewTextDraft } from './packaged-new-text-draft.ts'
import { expectProjectHome, expectSharedHome } from './packaged-project-home.ts'
import { registerPackagedReviewHandoffSmoke } from './packaged-review-handoff.ts'
import { registerPackagedReviewBatchSmoke } from './packaged-review-batch.ts'
import { registerPackagedSketchCropSmoke } from './packaged-sketch-crop.ts'
import { CONNECTED, launchDesktop } from './support.ts'
function launchPackaged(staged: string, fresh: string, home: string, profile: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) =>
        typeof value === 'string' &&
        !/^(path|node_options|node_path|electron_run_as_node|braskit_)/i.test(name),
    ),
  )
  return _electron.launch({
    executablePath: join(staged, 'Braskit.exe'),
    cwd: fresh,
    args: ['--lang=en-US'],
    env: {
      ...env,
      PATH: join(fresh, 'no installed tools'),
      BRASKIT_NODE: join(fresh, 'must not run.exe'),
      BRASKIT_WEB_URL: 'http://127.0.0.1:1',
      BRASKIT_HOME: home,
      BRASKIT_USER_DATA_DIR: profile,
    },
  })
}
registerPackagedReviewBatchSmoke(launchPackaged)
registerPackagedSketchCropSmoke(launchPackaged)
registerPackagedReviewHandoffSmoke(launchPackaged)

test('staged Windows desktop opens a Git project and the Agent panel with its bundled server', async () => {
  const staged = process.env.BRASKIT_STAGED_WINDOWS
  test.skip(process.platform !== 'win32' || !staged, 'The Windows staging job provides the package')
  if (!staged) throw new Error('Expected a staged Windows package')
  const fresh = await mkdtemp(join(tmpdir(), 'braskit-portable-'))
  const home = join(fresh, 'home')
  const folder = join(fresh, 'workspace with spaces')
  const bundled = join(staged, 'resources', 'runtime', 'node.exe')
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined

  try {
    execFileSync('git', ['init', '--quiet', folder], { stdio: 'ignore' })
    // The package must not need a checkout or an installed copy of Node.
    await access(bundled)
    app = await launchPackaged(staged, fresh, home, join(fresh, 'profile'))
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
    const page = await app.firstWindow()
    await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
    await expect(page).toHaveURL('braskit://app/index.html')
    const problems: string[] = []
    page.on('pageerror', (error) => problems.push(error.message))
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
    }, folder)
    const tools = page.getByRole('navigation', { name: 'Workbench tools' })
    await tools.getByRole('button', { name: 'Projects' }).click()
    const projects = page.getByTestId('panel-projects')
    await projects.getByRole('button', { name: 'Add project…' }).first().click()
    await expect(projects.locator('[data-testid="project-row"][data-inspection="ok"]')).toHaveCount(
      1,
    )
    await expect(projects.getByTestId('project-name')).toHaveText('workspace with spaces')

    await tools.getByRole('button', { name: 'Review chat' }).click()
    const agent = page.getByTestId('panel-agent')
    await expect(agent).toBeVisible()
    await agent.getByRole('combobox', { name: 'Choose a project' }).selectOption({ index: 1 })
    await agent.getByRole('textbox').fill('Review this sample.')
    await expect(agent.getByRole('button', { name: 'Send task', exact: true })).toBeDisabled()
    await expect(agent.getByRole('status')).toContainText('Not configured on this server')
    await tools.getByRole('button', { name: 'Settings' }).focus()
    await page.keyboard.press('Enter')
    const settings = page.getByTestId('panel-settings')
    await expect(settings.getByRole('heading', { name: 'Appearance' })).toBeVisible()
    const connections = settings.getByRole('region', { name: 'Connections' })
    await expect(connections.getByRole('status', { name: 'OpenAI Review' })).toHaveText(
      'Not configured on this server',
    )
    await settings.getByRole('radio', { name: 'Compact' }).check()
    await expect(settings.getByRole('radio', { name: 'Compact' })).toBeChecked()
    const reviewState = page
      .getByRole('contentinfo', { name: 'Workbench status' })
      .getByRole('button', { name: /Open connection settings/ })
    await expect(reviewState).toContainText('Not configured on this server')
    await tools.getByRole('button', { name: 'Review chat' }).click()
    await reviewState.focus()
    await page.keyboard.press('Enter')
    await expect(settings.getByRole('heading', { name: 'Connections' })).toBeFocused()
    await expect(page.locator('.dv-tab').filter({ hasText: 'Settings' })).toHaveCount(1)
    // Real Chromium reflow at 200%: the footer must wrap rather than hide the shortcut.
    const cssWidth = async () => {
      const box = await page.locator('html').boundingBox()
      if (!box) throw new Error('No document layout')
      return box.width
    }
    const width = await cssWidth()
    const zoom = await app.evaluate(({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0]!.webContents
      const initial = view.getZoomFactor()
      view.setZoomFactor(initial * 2)
      return initial
    })
    try {
      await expect.poll(cssWidth).toBeLessThan(width * 0.6)
      await expect
        .poll(async () => {
          const footer = await page
            .getByRole('contentinfo', { name: 'Workbench status' })
            .boundingBox()
          const button = await reviewState.boundingBox()
          return (
            !!footer &&
            !!button &&
            button.width > 0 &&
            button.height > 0 &&
            button.x >= footer.x - 1 &&
            button.x + button.width <= footer.x + footer.width + 1 &&
            button.y >= footer.y - 1 &&
            button.y + button.height <= footer.y + footer.height + 1
          )
        })
        .toBe(true)
    } finally {
      await app.evaluate(
        ({ BrowserWindow }, initial) =>
          BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(initial),
        zoom,
      )
    }
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact')
    await tools.getByRole('button', { name: 'Sketch board' }).click()
    await expect(page.getByTestId('sketch-canvas')).toBeVisible()
    await exercisePackagedGitHub(app, page, tools)
    const log = await readFile(join(home, 'logs', 'server.log'), 'utf8')
    expect(log).toContain('Server listening')
    expect(problems).toEqual([])
  } finally {
    await app?.close().catch(() => {})
    await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('staged Windows desktop compares a retained successful Review with pasted text', async () => {
  const staged = process.env.BRASKIT_STAGED_WINDOWS
  test.skip(process.platform !== 'win32' || !staged, 'The Windows staging job provides the package')
  if (!staged) throw new Error('Expected a staged Windows package')
  const fresh = await mkdtemp(join(tmpdir(), 'braskit-compare-review-'))
  const home = join(fresh, 'home')
  const folder = join(fresh, 'comparison project')
  const prompt = 'Review this comparison example.'
  const reply = 'Deterministic reply from the desktop test.'
  const original = '<strong data-original-fixture>Original text to compare.</strong>'
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  let fixture: Awaited<ReturnType<typeof launchAgentFixture>> | undefined

  try {
    execFileSync('git', ['init', '--quiet', folder], { stdio: 'ignore' })
    fixture = await launchAgentFixture(home)
    app = await launchDesktop(home, join(fresh, 'seed-profile'))
    const seedPage = await app.firstWindow()
    await expect(seedPage.locator(CONNECTED)).toBeVisible({ timeout: 20_000 })
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
    }, folder)
    const projects = seedPage.getByTestId('panel-projects')
    await projects.getByRole('button', { name: 'Add project…' }).first().click()
    await expect(projects.locator('[data-testid="project-row"][data-inspection="ok"]')).toHaveCount(
      1,
    )
    await seedPage.getByTestId('panel-welcome').getByRole('button', { name: 'Open agent' }).click()
    const seedAgent = seedPage.getByTestId('panel-agent')
    await seedAgent.getByRole('combobox', { name: 'Choose a project' }).selectOption({ index: 1 })
    await seedAgent.getByRole('textbox').fill(prompt)
    await seedAgent.getByRole('button', { name: 'Send task' }).click()
    const seedLog = seedAgent.getByRole('log')
    await expect(seedLog.getByTestId('agent-live-preview')).toBeVisible()
    await expect(seedLog.getByRole('button', { name: 'Compare with original' })).toHaveCount(0)
    fixture.release('complete')
    await expect(seedLog.getByText(reply, { exact: true })).toHaveCount(1)
    await expect(seedLog.getByRole('button', { name: 'Compare with original' })).toHaveCount(1)
    await app.close()
    app = undefined
    await fixture.close()
    fixture = undefined

    // Packaged mode does not accept the source fixture or its profile: only the durable review
    // survives. The actual staged app must open it using its own bundled server.
    app = await launchPackaged(staged, fresh, home, join(fresh, 'packaged-profile'))
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
    const page = await app.firstWindow()
    await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
    await expect(page).toHaveURL('braskit://app/index.html')
    await page.getByTestId('panel-welcome').getByRole('button', { name: 'Open agent' }).click()
    const agent = page.getByTestId('panel-agent')
    await agent.getByRole('combobox', { name: 'Choose a project' }).selectOption({ index: 1 })
    await agent.getByRole('combobox', { name: 'Session' }).selectOption({ label: prompt })
    const transcript = agent.getByRole('log')
    await expect(transcript.getByText(reply, { exact: true })).toBeVisible()
    const open = transcript.getByRole('button', { name: 'Compare with original' })
    await open.click()
    const dialog = page.getByRole('dialog', { name: 'Compare with original' })
    const input = dialog.getByRole('textbox', { name: 'Original text' })
    await input.fill(original)
    await dialog.getByRole('button', { name: 'Compare', exact: true }).click()
    const diff = dialog.getByTestId('review-comparison-diff')
    await expect(diff).toContainText('− ' + original)
    await expect(diff).toContainText('+ ' + reply)
    await expect(diff.locator('[data-original-fixture]')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await open.click()
    await expect(input).toHaveValue('')
    await expect(diff).toHaveCount(0)
  } finally {
    try {
      await app?.close()
    } finally {
      try {
        await fixture?.close()
      } finally {
        await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
      }
    }
  }
})

test('staged Windows desktop retains separate project workbenches without leaking drafts', async () => {
  const staged = process.env.BRASKIT_STAGED_WINDOWS
  test.skip(process.platform !== 'win32' || !staged, 'The Windows staging job provides the package')
  if (!staged) throw new Error('Expected a staged Windows package')
  const fresh = await mkdtemp(join(tmpdir(), 'braskit-project-layouts-'))
  const home = join(fresh, 'home')
  const profile = join(fresh, 'profile')
  const alpha = 'Alpha layout'
  const beta = 'Beta layout'
  const draft = 'Unsent Alpha-only draft'
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  async function open() {
    const desktop = await launchPackaged(staged!, fresh, home, profile)
    app = desktop
    expect(await desktop.evaluate(({ app }) => app.isPackaged)).toBe(true)
    const page = await desktop.firstWindow()
    await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
    const picker = page.getByRole('combobox', { name: 'Workbench project' })
    const welcome = page.getByTestId('panel-welcome')
    const agent = page.getByTestId('panel-agent')
    const tab = (name: string) => page.locator('.dv-tab').filter({ hasText: name })
    const expectHome = (name: string, other: string) => expectProjectHome(welcome, name, other)
    const expectSharedWelcome = () => expectSharedHome(welcome)
    return { desktop, page, picker, welcome, agent, tab, expectHome, expectSharedWelcome }
  }
  try {
    const { desktop, page, picker, welcome, agent, tab, expectHome, expectSharedWelcome } =
      await open()
    await expectSharedWelcome()
    for (const name of [alpha, beta]) {
      const folder = join(fresh, name)
      await mkdir(folder)
      await desktop.evaluate(({ dialog }, selected) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
      }, folder)
      await page
        .getByTestId('panel-projects')
        .getByRole('button', { name: 'Add project…' })
        .first()
        .click()
      await expect(picker.getByRole('option', { name, exact: true })).toBeEnabled()
    }

    const projectRow = (name: string) =>
      page
        .getByTestId('panel-projects')
        .getByTestId('project-row')
        .filter({
          has: page.getByText(name, { exact: true }),
        })
    const openAlpha = projectRow(alpha).getByRole('button', {
      name: /^Open workbench: Alpha layout \(/,
    })
    await expect(openAlpha).toBeEnabled()
    await openAlpha.press('Enter')
    await expect(picker.locator('option:checked')).toHaveText(alpha)
    await expect(projectRow(alpha).getByText('Current workbench', { exact: true })).toBeVisible()
    await expectHome(alpha, beta)
    await expect(tab('Agent')).toHaveCount(0)
    await welcome.getByRole('button', { name: 'Open agent', exact: true }).click()
    const agentProject = agent.getByRole('combobox', { name: 'Choose a project' })
    await expect(agentProject.locator('option:checked')).toContainText(alpha)
    await agent.getByRole('textbox').fill(draft)
    await expect(agent.getByRole('button', { name: 'Send task', exact: true })).toBeDisabled()
    await expect(agent.getByRole('combobox', { name: 'Session', exact: true })).toHaveValue('')
    await expect(tab('Agent')).toBeVisible()
    await expect(tab('Settings')).toHaveCount(0)

    await picker.selectOption({ label: beta })
    const warning = page.getByRole('alertdialog', { name: 'Switch workbench?' })
    await expect(warning).toContainText(beta)
    await expect(warning.getByRole('button', { name: 'Stay here' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(warning).toHaveCount(0)
    await expect(picker).toBeFocused()
    await expect(picker.locator('option:checked')).toHaveText(alpha)
    await expect(agent.getByRole('textbox')).toHaveValue(draft)
    const openBeta = projectRow(beta).getByRole('button', {
      name: /^Open workbench: Beta layout \(/,
    })
    await expect(openBeta).toBeVisible()
    await openBeta.press('Enter')
    await expect(warning).toBeVisible()
    await expect(warning.getByRole('button', { name: 'Stay here' })).toBeFocused()
    await warning.getByRole('button', { name: 'Discard and switch' }).click()
    await expect(tab('Agent')).toHaveCount(0)
    await expectHome(beta, alpha)
    await welcome.getByRole('button', { name: 'Open connection settings', exact: true }).click()
    await expect(tab('Settings')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Connections', exact: true })).toBeFocused()
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await expectHome(beta, alpha)
    await welcome.getByRole('button', { name: 'Open agent', exact: true }).click()
    await expect(agentProject.locator('option:checked')).toContainText(beta)
    await expect(agent.getByRole('textbox')).toHaveValue('')
    await expect(agent.getByRole('combobox', { name: 'Session', exact: true })).toHaveValue('')
    await expect(tab('Settings')).toBeVisible()

    await picker.selectOption({ label: alpha })
    await picker.selectOption({ label: beta })
    await picker.selectOption({ label: alpha })
    await expect(tab('Agent')).toBeVisible()
    await expect(tab('Settings')).toHaveCount(0)
    await expect(agentProject.locator('option:checked')).toContainText(alpha)
    await expect(agent.getByRole('textbox')).toHaveValue('')
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await expectHome(alpha, beta)
    await welcome.getByRole('button', { name: 'Open agent', exact: true }).click()
    await expect(tab('Agent')).toHaveCount(1)
    await expect(agent.getByRole('textbox')).toHaveValue('')
    await exercisePackagedNewTextDraft(page, join(fresh, alpha), desktop)
    await desktop.close()
    app = undefined

    const restored = await open()
    await expect(restored.picker).toHaveValue('')
    await expect(restored.welcome).toBeVisible()
    await restored.expectSharedWelcome()
    await expect(restored.tab('Agent')).toHaveCount(0)
    await expect(restored.tab('Settings')).toHaveCount(0)
    await restored.picker.selectOption({ label: beta })
    await expect(restored.tab('Settings')).toBeVisible()
    await expect(restored.tab('Agent')).toBeVisible()
    await restored.page.getByRole('button', { name: 'Home', exact: true }).click()
    await restored.expectHome(beta, alpha)
    await restored.picker.selectOption({ label: alpha })
    await expect(restored.tab('Agent')).toBeVisible()
    await expect(restored.tab('Settings')).toHaveCount(0)
    await restored.page.getByRole('button', { name: 'Home', exact: true }).click()
    await restored.expectHome(alpha, beta)
  } finally {
    await app?.close().catch(() => {})
    await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('staged Windows desktop downloads only the chosen draft without changing either source', async () => {
  const staged = process.env.BRASKIT_STAGED_WINDOWS
  test.skip(process.platform !== 'win32' || !staged, 'The Windows staging job provides the package')
  if (!staged) throw new Error('Expected a staged Windows package')
  const fresh = await mkdtemp(join(tmpdir(), 'braskit-local-file-'))
  const selected = join(fresh, 'fixture text.txt')
  const other = join(fresh, 'second.txt')
  const copy = join(fresh, 'downloaded-copy.txt')
  const original = 'fixture text\r\n<literal-markup>'
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    await writeFile(selected, original)
    await writeFile(other, 'edited locally\r\nend')
    app = await launchPackaged(staged, fresh, join(fresh, 'home'), join(fresh, 'profile'))
    const page = await app.firstWindow()
    await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
    const tools = page.getByRole('navigation', { name: 'Workbench tools' })
    await tools.getByRole('button', { name: 'Local file' }).click()
    const panel = page.getByTestId('panel-local-file')
    // Intercept this isolated session before any file is opened. An unexpected download
    // must fail the test, not open a save dialog or write to the user's Downloads.
    const win = await app.browserWindow(page)
    const gate = await win.evaluateHandle((win, path) => {
      const state = { armed: false, count: 0, result: 'waiting' }
      const contents: WebContents = win.webContents
      contents.session.on('will-download', (event, item, source) => {
        state.count++
        if (
          !state.armed ||
          state.count !== 1 ||
          source !== contents ||
          !item.getURL().startsWith('blob:') ||
          item.getFilename() !== 'braskit-draft.txt'
        ) {
          event.preventDefault()
          state.result = 'unexpected'
          return
        }
        item.setSavePath(path)
        item.once('done', (_event, result) => {
          state.result = result
        })
      })
      return state
    }, copy)
    const chooser = page.waitForEvent('filechooser')
    await panel.getByLabel('Choose local text files').click()
    await (await chooser).setFiles([selected, other])
    await expect(panel.getByTestId('local-file-name')).toHaveText('fixture text.txt')
    const draft = panel.getByRole('textbox', { name: 'Local draft' })
    await expect(draft).toHaveValue('fixture text\n<literal-markup>')
    await draft.press('Control+a')
    await page.keyboard.insertText('edited locally\nend')
    await expect(draft).toHaveValue('edited locally\nend')
    // Positive control: there is a real Chromium edit that Undo would change in file A.
    await draft.press('Control+z')
    await expect(draft).toHaveValue('fixture text\n<literal-markup>')
    await draft.press('Control+y')
    await expect(draft).toHaveValue('edited locally\nend')
    const switcher = panel.getByRole('combobox', { name: 'Open files' })
    await switcher.focus()
    await switcher.press('End')
    await expect(panel.getByTestId('local-file-name')).toHaveText('second.txt')
    await expect(switcher).toBeFocused()
    // B starts with exactly A's edited value; no DOM write should be needed to switch.
    await draft.press('Control+z')
    await expect(draft).toHaveValue('edited locally\nend')
    await draft.press('Control+y')
    await expect(draft).toHaveValue('edited locally\nend')
    await draft.press('Control+Home')
    await draft.press('Shift+End')
    await page.keyboard.insertText('second temporary 😀')
    await exercisePackagedOpenDraftSearch(panel)
    const edited = 'second revised 😀\nend\nend'
    await panel.getByRole('button', { name: 'Find in draft' }).click()
    const search = panel.getByRole('textbox', { name: 'Find literal text' })
    await expect(search).toBeFocused()
    await search.fill('temporary')
    await panel.getByRole('textbox', { name: 'Replace with' }).fill('revised')
    await search.press('Enter')
    await expect(draft).toBeFocused()
    await expect(panel.getByText('Match 1 of 1', { exact: true })).toBeVisible()
    expect(
      await draft.evaluate((node) => {
        const area = node as unknown as {
          value: string
          selectionStart: number
          selectionEnd: number
        }
        return area.value.slice(area.selectionStart, area.selectionEnd)
      }),
    ).toBe('temporary')
    await panel.getByRole('button', { name: 'Replace selected match' }).click()
    await expect(draft).toHaveValue(edited)
    await draft.press('Escape')
    await expect(search).toHaveCount(0)
    await expect(draft).toBeFocused()
    await panel.getByRole('button', { name: 'Compare draft' }).click()
    const comparison = panel.getByTestId('local-file-diff')
    await expect(comparison).toContainText('+ second revised')
    expect(await gate.evaluate((s) => s.count)).toBe(0)
    await gate.evaluate((s) => {
      s.armed = true
    })
    await panel.getByRole('button', { name: 'Download draft copy (.txt)' }).press('Enter')
    await expect.poll(() => gate.evaluate((s) => s.result)).toBe('completed')
    expect(await readFile(copy)).toEqual(Buffer.from('second revised 😀\r\nend\r\nend', 'utf8'))
    await expect(draft).toHaveValue(edited)
    await expect(comparison).toContainText('+ second revised')
    await switcher.focus()
    await switcher.press('Home')
    await expect(draft).toHaveValue('edited locally\nend')
    await panel.getByRole('button', { name: 'Compare draft' }).click()
    await expect(panel.getByTestId('local-file-diff')).toContainText('+ edited locally')
    await expect(panel.locator('literal-markup')).toHaveCount(0)
    await panel.getByRole('button', { name: 'Reset draft' }).click()
    await expect(draft).toHaveValue('fixture text\n<literal-markup>')
    await panel.getByRole('button', { name: 'Clear all files' }).click()
    await expect(draft).toHaveCount(0)
    expect(await readFile(selected, 'utf8')).toBe(original)
    expect(await readFile(other, 'utf8')).toBe('edited locally\r\nend')
    expect(await gate.evaluate((s) => s.count)).toBe(1)
  } finally {
    await app?.close().catch(() => {})
    await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
  }
})
