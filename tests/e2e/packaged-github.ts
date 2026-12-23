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
      if (url.href === root)
        return Response.json({
          full_name: 'fixture-org/example',
          private: false,
          visibility: 'public',
        })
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
      if (url.href === root + '/pulls?state=open&per_page=10&page=1')
        return Response.json([
          {
            number: 2,
            title: 'Injected public pull request',
            state: 'open',
            url: root + '/pulls/2',
          },
        ])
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
  // Packaged Windows is still not an approved Git executable/ACL boundary.
  await tools.getByRole('button', { name: 'Worktrees' }).click()
  await expect(page.getByTestId('worktree-unavailable')).toBeVisible()
  await tools.getByRole('button', { name: 'GitHub', exact: true }).click()
  await expect(shortlist.getByText('fixture-org/example#1')).toBeVisible()
  await expect(shortlist.getByText('fixture-org/example#2')).toBeVisible()
  await shortlist.getByRole('button', { name: 'Clear shortlist' }).click()
  await expect(shortlist.getByText('0 / 10 selected')).toBeVisible()
  expect(await probeGitHub()).toEqual({ prompts: 2, gets: 4 })
  await tools.getByRole('button', { name: 'Worktrees' }).click()
  await expect(page.getByTestId('worktree-unavailable')).toBeVisible()
}
