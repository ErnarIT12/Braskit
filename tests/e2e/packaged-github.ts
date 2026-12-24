import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'

export async function exercisePackagedGitHub(app: ElectronApplication, page: Page, tools: Locator) {
  await tools.getByRole('button', { name: 'GitHub', exact: true }).click()
  const github = page.getByTestId('panel-github')
  await expect(github.getByRole('textbox', { name: 'Public repository' })).toBeVisible()
  await expect(github.getByRole('button', { name: 'Load page' })).toBeDisabled()
  await expect(github.getByRole('status')).toContainText('Enter an owner and repository')

  // Exercise the packaged preload/IPC and native consent path without any external request.
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const root = 'https://api.github.com/repos/fixture-org/example'
    const meta = { id: 42, full_name: 'fixture-org/example', private: false, visibility: 'public' }
    const sha = 'a'.repeat(40)
    const pull = {
      number: 2,
      title: 'Injected public pull request',
      state: 'open',
      url: root + '/pulls/2',
      base: { repo: meta },
      head: { repo: meta, sha },
    }
    const state = { prompts: 0, gets: 0 }
    Reflect.set(globalThis, 'braskitGitHubSmokeState', state)
    BrowserWindow.getAllWindows()[0]?.focus()
    dialog.showMessageBox = async (...args: unknown[]) => {
      const options = args.at(-1)
      if (
        options === null ||
        typeof options !== 'object' ||
        !('detail' in options) ||
        typeof options.detail !== 'string' ||
        !options.detail.startsWith('fixture-org/example\n')
      )
        throw new Error('Unexpected native approval text')
      state.prompts++
      return { response: state.prompts === 1 ? 1 : 0, checkboxChecked: false }
    }
    const get = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = new URL(href)
      if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return get(input, init)
      state.gets++
      if (url.href === root) return Response.json(meta)
      if (url.href === root + '/issues?state=open&per_page=10&page=1')
        return Response.json([
          {
            number: 1,
            title: 'Injected public issue',
            state: 'open',
            repository_url: root,
            body: 'Synthetic omitted issue text',
            html_url: 'https://example.invalid/omitted',
          },
        ])
      if (url.href === root + '/pulls?state=open&per_page=10&page=1') return Response.json([pull])
      if (url.href === root + '/pulls/2') return Response.json(pull)
      if (url.href === root + '/commits/' + sha + '/check-runs?filter=latest&per_page=10&page=1')
        return Response.json({
          total_count: 2,
          check_runs: [
            {
              id: 1,
              name: 'Injected build',
              status: 'in_progress',
              conclusion: null,
              head_sha: sha,
              url: root + '/check-runs/1',
              output: { summary: 'Synthetic omitted check summary' },
              details_url: 'https://example.invalid/omitted-check',
            },
            {
              id: 2,
              name: 'Injected test',
              status: 'completed',
              conclusion: 'failure',
              head_sha: sha,
              url: root + '/check-runs/2',
            },
          ],
        })
      throw new Error('Unexpected network request in GitHub smoke')
    }
  })
  const probeGitHub = () => app.evaluate(() => Reflect.get(globalThis, 'braskitGitHubSmokeState'))
  await github.getByRole('textbox', { name: 'Public repository' }).fill('fixture-org/example')
  expect(await probeGitHub()).toEqual({ prompts: 0, gets: 0 })
  await github.getByRole('button', { name: 'Load page' }).click()
  await expect(github.getByRole('status')).toHaveText('The public GitHub request was not approved.')
  expect(await probeGitHub()).toEqual({ prompts: 1, gets: 0 })
  await github.getByRole('button', { name: 'Load page' }).click()
  await expect(github.getByText('Injected public issue')).toBeVisible()
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 2 })
  const shortlist = github.getByRole('region', { name: 'Shortlist' })
  await github.getByRole('button', { name: 'Add Issue #1 to shortlist' }).press('Enter')
  await expect(shortlist.getByText('fixture-org/example#1')).toBeVisible()
  await expect(shortlist.getByText('Issue · State when added: Open')).toBeVisible()
  await expect(github.getByText('Synthetic omitted issue text')).toHaveCount(0)
  await expect(github.getByRole('link')).toHaveCount(0)
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 2 })
  await github.getByRole('combobox', { name: 'List' }).selectOption('pulls')
  await expect(shortlist.getByText('fixture-org/example#1')).toBeVisible()
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 2 })
  await github.getByRole('button', { name: 'Load page' }).click()
  await github.getByRole('button', { name: 'Add Pull request #2 to shortlist' }).click()
  await expect(shortlist.getByText('fixture-org/example#2')).toBeVisible()
  await expect(shortlist.getByText('2 / 10 selected')).toBeVisible()
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 4 })
  await github.getByRole('button', { name: 'Check PR #2 head', exact: true }).click()
  const checks = github.getByRole('region', { name: 'PR #2 head checks' })
  await expect(checks.getByText('Head ' + 'a'.repeat(12), { exact: true })).toBeVisible()
  await expect(checks.getByText('Injected build', { exact: true })).toBeVisible()
  await expect(checks.getByText('In progress', { exact: true })).toBeVisible()
  await expect(checks.getByText('Completed · Failure', { exact: true })).toBeVisible()
  await expect(checks.getByText('Synthetic omitted check summary')).toHaveCount(0)
  await expect(checks.getByRole('link')).toHaveCount(0)
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 7 })
  await checks.getByRole('button', { name: 'Close head checks' }).click()
  await expect(checks).toHaveCount(0)
  const boardView = shortlist.getByRole('button', { name: 'Planning board', exact: true })
  const listView = shortlist.getByRole('button', { name: 'List view', exact: true })
  const board = shortlist.getByRole('region', { name: 'Local planning board', exact: true })
  const todo = board.getByRole('region', { name: 'To do', exact: true })
  const doing = board.getByRole('region', { name: 'In progress', exact: true })
  const done = board.getByRole('region', { name: 'Done', exact: true })
  const heading = shortlist.getByRole('heading', { name: 'Shortlist', exact: true })
  const boardHeading = board.getByRole('heading', { name: 'Local planning board', exact: true })
  const issueStage = (lane: Locator) =>
    lane.getByRole('combobox', {
      name: 'Local stage for Issue fixture-org/example#1',
      exact: true,
    })
  const pullStage = (lane: Locator) =>
    lane.getByRole('combobox', {
      name: 'Local stage for Pull request fixture-org/example#2',
      exact: true,
    })
  await boardView.press('Enter')
  await expect(boardView).toHaveAttribute('aria-pressed', 'true')
  await expect(board).toBeVisible()
  await expect(issueStage(todo)).toHaveValue('todo')
  await expect(pullStage(todo)).toHaveValue('todo')
  await expect(doing.getByText('fixture-org/example#1', { exact: true })).toHaveCount(0)
  await expect(done.getByText('fixture-org/example#2', { exact: true })).toHaveCount(0)
  await issueStage(todo).selectOption('doing')
  await expect(issueStage(doing)).toHaveValue('doing')
  await expect(doing.getByText('fixture-org/example#1', { exact: true })).toBeVisible()
  await expect(todo.getByText('fixture-org/example#1', { exact: true })).toHaveCount(0)
  await expect(boardHeading).toBeFocused()
  await pullStage(todo).selectOption('done')
  await expect(pullStage(done)).toHaveValue('done')
  await expect(done.getByText('fixture-org/example#2', { exact: true })).toBeVisible()
  await expect(todo.getByText('fixture-org/example#2', { exact: true })).toHaveCount(0)
  await expect(boardHeading).toBeFocused()
  await expect(doing.getByText('Issue · State when added: Open', { exact: true })).toBeVisible()
  await expect(
    done.getByText('Pull request · State when added: Open', { exact: true }),
  ).toBeVisible()
  await expect(shortlist.getByText('2 / 10 selected')).toBeVisible()
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 7 })
  await listView.click()
  await expect(listView).toHaveAttribute('aria-pressed', 'true')
  await expect(board).toHaveCount(0)
  await expect(shortlist.getByText('fixture-org/example#1', { exact: true })).toBeVisible()
  await expect(shortlist.getByText('fixture-org/example#2', { exact: true })).toBeVisible()
  await expect(shortlist.getByText('Issue · State when added: Open', { exact: true })).toBeVisible()
  await expect(
    shortlist.getByText('Pull request · State when added: Open', { exact: true }),
  ).toBeVisible()
  await boardView.click()
  await expect(issueStage(doing)).toHaveValue('doing')
  await expect(pullStage(done)).toHaveValue('done')
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 7 })
  // Packaged Windows is still not an approved Git executable/ACL boundary.
  await tools.getByRole('button', { name: 'Worktrees' }).click()
  await expect(page.getByTestId('worktree-unavailable')).toBeVisible()
  await tools.getByRole('button', { name: 'GitHub', exact: true }).click()
  await expect(shortlist.getByText('fixture-org/example#1')).toBeVisible()
  await expect(shortlist.getByText('fixture-org/example#2')).toBeVisible()
  await expect(issueStage(doing)).toHaveValue('doing')
  await expect(pullStage(done)).toHaveValue('done')
  await listView.click()
  await shortlist
    .getByRole('button', {
      name: 'Remove Issue fixture-org/example#1 from shortlist',
      exact: true,
    })
    .press('Enter')
  await expect(heading).toBeFocused()
  await expect(shortlist.getByText('fixture-org/example#1', { exact: true })).toHaveCount(0)
  await expect(shortlist.getByText('fixture-org/example#2', { exact: true })).toBeVisible()
  await expect(shortlist.getByText('1 / 10 selected')).toBeVisible()
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 7 })
  await shortlist.getByRole('button', { name: 'Clear shortlist' }).click()
  await expect(shortlist.getByText('0 / 10 selected')).toBeVisible()
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 7 })
  await tools.getByRole('button', { name: 'Worktrees' }).click()
  await expect(page.getByTestId('worktree-unavailable')).toBeVisible()
}
