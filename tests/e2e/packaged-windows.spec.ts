import { execFileSync } from 'node:child_process'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, expect, test } from '@playwright/test'
import { CONNECTED } from './support.ts'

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
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name, value]) =>
          typeof value === 'string' &&
          !/^(path|node_options|node_path|electron_run_as_node|braskit_)/i.test(name),
      ),
    )
    app = await _electron.launch({
      executablePath: join(staged, 'Braskit.exe'),
      cwd: fresh,
      args: ['--lang=en-US'],
      env: {
        ...env,
        PATH: join(fresh, 'no installed tools'),
        BRASKIT_NODE: join(fresh, 'must not run.exe'),
        BRASKIT_WEB_URL: 'http://127.0.0.1:1',
        BRASKIT_HOME: home,
        BRASKIT_USER_DATA_DIR: join(fresh, 'profile'),
      },
    })
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
    const page = await app.firstWindow()
    await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
    await expect(page).toHaveURL('braskit://app/index.html')
    const problems: string[] = []
    page.on('pageerror', (error) => problems.push(error.message))
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
    }, folder)
    const projects = page.getByTestId('panel-projects')
    await projects.getByRole('button', { name: 'Add project…' }).first().click()
    await expect(projects.locator('[data-testid="project-row"][data-inspection="ok"]')).toHaveCount(
      1,
    )
    await expect(projects.getByTestId('project-name')).toHaveText('workspace with spaces')

    const welcome = page.getByTestId('panel-welcome')
    await welcome.getByRole('button', { name: 'Open agent' }).click()
    const agent = page.getByTestId('panel-agent')
    await expect(agent).toBeVisible()
    await agent.getByRole('combobox', { name: 'Choose a project' }).selectOption({ index: 1 })
    await agent.getByRole('textbox').fill('Review this sample.')
    await expect(agent.getByRole('button', { name: 'Send task', exact: true })).toBeEnabled()

    // Packaged Windows is still not an approved Git executable/ACL boundary.
    if (!(await page.getByTestId('panel-worktrees').isVisible())) {
      // The Agent and Welcome panels can be tabs in the same dock.
      if (!(await welcome.isVisible()))
        await page.locator('.dv-tab').filter({ hasText: 'Welcome' }).click()
      await welcome.getByRole('button', { name: 'Review worktrees' }).click()
    }
    await expect(page.getByTestId('worktree-unavailable')).toBeVisible()
    const log = await readFile(join(home, 'logs', 'server.log'), 'utf8')
    expect(log).toContain('Server listening')
    expect(problems).toEqual([])
  } finally {
    await app?.close().catch(() => {})
    await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
  }
})
