import { execFileSync } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { exerciseLinuxWorkspaceFoundation } from './linux-workspace-foundation.ts'
import { createRun } from './support.ts'

async function openPanel(page: Page, title: 'Projects' | 'Worktrees') {
  const target = page.getByTestId(`panel-${title.toLowerCase()}`)
  const tools = page.getByRole('navigation', { name: 'Workbench tools' })
  await tools.getByRole('button', { name: title, exact: true }).click()
  await expect(target).toBeVisible()
  return target
}

function chooseFolder(app: ElectronApplication, path: string) {
  return app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
  }, path)
}

function git(folder: string, ...args: string[]) {
  return execFileSync('/usr/bin/git', ['--no-optional-locks', '-C', folder, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  })
}

test('worktree review fails closed on unsupported Windows installations', async () => {
  test.skip(process.platform !== 'win32', 'Windows must not run an unverified Git')
  const run = createRun()
  try {
    await run.init()
    const { page } = await run.launch()
    const worktrees = await openPanel(page, 'Worktrees')
    await expect(worktrees.getByTestId('worktree-unavailable')).toBeVisible()
    await expect(worktrees.getByRole('button', { name: 'Attach existing worktree…' })).toHaveCount(
      0,
    )
    await expect(worktrees.getByTestId('worktree-diff')).toHaveCount(0)
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
  }
})

test('reviews two separate local staged worktrees and retains attachments without changing Git', async () => {
  test.skip(process.platform !== 'linux', 'verified system Git is available only on Linux')
  const root = await mkdtemp(join(tmpdir(), 'braskit-worktrees-'))
  const main = join(root, 'main')
  const a = join(root, 'worktree-a')
  const b = join(root, 'worktree-b')
  const unrelated = join(root, 'unrelated')
  const marker = join(root, 'external-driver-was-called')
  const run = createRun()
  try {
    await run.init()
    await mkdir(main)
    await mkdir(unrelated)
    git(main, 'init', '--quiet')
    git(unrelated, 'init', '--quiet')
    await writeFile(join(main, '.gitattributes'), 'edit.txt diff=braskit-test\n')
    await writeFile(join(main, 'edit.txt'), 'base\n')
    git(main, 'add', '.gitattributes', 'edit.txt')
    git(
      main,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'base',
    )
    git(main, 'worktree', 'add', '--quiet', '-b', 'sample-a', a)
    git(main, 'worktree', 'add', '--quiet', '-b', 'sample-b', b)
    await writeFile(join(main, 'edit.txt'), 'DIRTY_MAIN\n')
    await writeFile(join(a, 'edit.txt'), 'STAGED_ALPHA\n')
    await writeFile(join(b, 'edit.txt'), 'STAGED_BRAVO\n')
    git(a, 'add', 'edit.txt')
    git(b, 'add', 'edit.txt')
    await writeFile(join(a, 'edit.txt'), 'UNSTAGED_ALPHA\n')

    // A harmless fixture command would leave a marker if an external diff/textconv ran.
    const script = join(root, 'driver')
    await writeFile(script, '#!/bin/sh\nprintf ran > ' + JSON.stringify(marker) + '\n', {
      mode: 0o700,
    })
    git(main, 'config', 'diff.external', script)
    git(main, 'config', 'diff.braskit-test.textconv', script)
    const states = [main, a, b].map((folder) => ({
      status: git(folder, 'status', '--porcelain=v1'),
      stagedBlob: git(folder, 'rev-parse', ':edit.txt'),
    }))

    const first = await run.launch()
    const firstProjects = await openPanel(first.page, 'Projects')
    await chooseFolder(first.app, main)
    await firstProjects.getByRole('button', { name: 'Add project…' }).first().click()
    await expect(
      first.page.locator('[data-testid="project-row"][data-inspection="ok"]'),
    ).toHaveCount(1)
    const worktrees = await openPanel(first.page, 'Worktrees')
    const parent = worktrees.getByRole('combobox', { name: 'Parent Git project' })
    const selection = worktrees.getByRole('combobox', { name: 'Attached worktree' })
    const attach = worktrees.getByRole('button', { name: 'Attach existing worktree…' })
    const refresh = worktrees.getByRole('button', { name: 'Refresh staged diff' })
    await parent.selectOption({ label: 'main' })

    for (const rejected of [main, unrelated]) {
      await chooseFolder(first.app, rejected)
      await attach.click()
      await expect(worktrees.getByRole('alert')).toHaveText(
        'Choose a linked worktree that belongs to this project and still exists.',
      )
      await expect(selection.locator('option')).toHaveCount(1)
    }

    for (const [folder, added, excluded] of [
      [a, 'STAGED_ALPHA', 'STAGED_BRAVO'],
      [b, 'STAGED_BRAVO', 'STAGED_ALPHA'],
    ] as const) {
      await chooseFolder(first.app, folder)
      await attach.click()
      await expect(selection.locator('option', { hasText: folder })).toHaveCount(1)
      await selection.selectOption({ label: folder })
      await expect(worktrees.getByTestId('worktree-diff')).toHaveCount(0)
      await refresh.click()
      const diff = worktrees.getByTestId('worktree-diff')
      await expect(diff).toHaveValue(new RegExp('\\+' + added))
      await expect(diff).not.toHaveValue(new RegExp(excluded))
      await expect(diff).not.toHaveValue(/UNSTAGED_ALPHA/)
      await expect(diff).not.toHaveValue(/DIRTY_MAIN/)
      await expect(
        worktrees.getByRole('button', { name: 'Prepare selected diff for Review' }),
      ).toHaveCount(0)
    }
    await first.app.close()

    const second = await run.launch()
    const reopened = await openPanel(second.page, 'Worktrees')
    await reopened
      .getByRole('combobox', { name: 'Parent Git project' })
      .selectOption({ label: 'main' })
    const saved = reopened.getByRole('combobox', { name: 'Attached worktree' })
    await expect(saved.locator('option')).toHaveCount(3)
    await saved.selectOption({ label: a })
    await expect(reopened.getByTestId('worktree-diff')).toHaveCount(0)
    await reopened.getByRole('button', { name: 'Refresh staged diff' }).click()
    await expect(reopened.getByTestId('worktree-diff')).toHaveValue(/\+STAGED_ALPHA/)

    // A local include is rejected instead of being evaluated in the diff command.
    const extra = join(root, 'fixture-config')
    await writeFile(extra, '[user]\n\tname = fixture-only\n')
    git(main, 'config', 'include.path', extra)
    await reopened.getByRole('button', { name: 'Refresh staged diff' }).click()
    await expect(reopened.getByRole('alert')).toHaveText(
      'Choose a linked worktree that belongs to this project and still exists.',
    )
    await expect(reopened.getByTestId('worktree-diff')).toHaveCount(0)
    git(main, 'config', '--unset', 'include.path')

    // A worktree cannot share writable Git metadata with other local users.
    const config = join(main, '.git', 'config')
    await chmod(config, 0o664)
    await reopened.getByRole('button', { name: 'Refresh staged diff' }).click()
    await expect(reopened.getByRole('alert')).toHaveText(
      'Choose a linked worktree that belongs to this project and still exists.',
    )
    await expect(reopened.getByTestId('worktree-diff')).toHaveCount(0)
    await chmod(config, 0o644)

    expect(
      [main, a, b].map((folder) => ({
        status: git(folder, 'status', '--porcelain=v1'),
        stagedBlob: git(folder, 'rev-parse', ':edit.txt'),
      })),
    ).toEqual(states)
    expect(await readFile(join(main, 'edit.txt'), 'utf8')).toBe('DIRTY_MAIN\n')
    expect(await readFile(join(a, 'edit.txt'), 'utf8')).toBe('UNSTAGED_ALPHA\n')
    expect(await readFile(join(b, 'edit.txt'), 'utf8')).toBe('STAGED_BRAVO\n')
    await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    // The scoped Workbench cannot browse the other registered Git project.
    const secondProjects = await openPanel(second.page, 'Projects')
    await chooseFolder(second.app, unrelated)
    await secondProjects.getByRole('button', { name: 'Add project…' }).first().click()
    await expect(
      second.page.locator('[data-testid="project-row"][data-inspection="ok"]'),
    ).toHaveCount(2)
    await second.page
      .getByRole('combobox', { name: 'Workbench project' })
      .selectOption({ label: 'main' })
    const tools = second.page.getByRole('navigation', { name: 'Workbench tools' })
    const projects = second.page.getByTestId('panel-projects')
    const server = second.page.getByTestId('panel-server')
    await expect(projects).toBeVisible()
    await expect(server).toBeVisible()
    const projectsGroup = second.page.locator('.dv-groupview').filter({ has: projects })
    const serverGroup = second.page.locator('.dv-groupview').filter({ has: server })
    await expect(projectsGroup).toHaveCount(1)
    await expect(serverGroup).toHaveCount(1)
    await expect(projectsGroup.getByTestId('panel-server')).toHaveCount(0)
    await projectsGroup
      .locator('.dv-tab')
      .filter({ hasText: /^Projects$/ })
      .click()
    await tools.getByRole('button', { name: 'Review chat' }).click()
    const agent = second.page.getByTestId('panel-agent')
    const task = agent.getByRole('textbox', { name: 'Paste text and describe what to review' })
    await expect(task).toHaveValue('')
    await expect(agent).toBeVisible()
    await serverGroup
      .locator('.dv-tab')
      .filter({ hasText: /^Server$/ })
      .click()
    const scoped = await openPanel(second.page, 'Worktrees')
    await expect(agent).toBeVisible()
    const scopedParent = scoped.getByRole('combobox', { name: 'Parent Git project' })
    await expect(scopedParent).toBeDisabled()
    await expect(scopedParent.locator('option:checked')).toHaveText('main')
    await expect(scopedParent.getByRole('option', { name: 'unrelated' })).toHaveCount(0)
    await scoped.getByRole('combobox', { name: 'Attached worktree' }).selectOption({ label: a })
    await scoped.getByRole('button', { name: 'Refresh staged diff' }).click()
    const snapshot = scoped.getByRole('textbox', { name: 'Loaded staged diff' })
    await expect(snapshot).toHaveValue(/\+STAGED_ALPHA/)
    await expect(snapshot).toHaveJSProperty('readOnly', true)
    const literal = '+STAGED_ALPHA'
    async function readDiffSelection() {
      // The alert dialog hides background roles; inspect only the scoped snapshot textarea.
      return scoped.locator('textarea').evaluate((node) => {
        const area = node as unknown as {
          value: string
          selectionStart: number
          selectionEnd: number
        }
        const { selectionStart: start, selectionEnd: end } = area
        return { start, end, text: area.value.slice(start, end) }
      })
    }
    async function selectDiff() {
      const expected = await snapshot.evaluate((node, text) => {
        const area = node as unknown as {
          value: string
          focus(): void
          setSelectionRange(start: number, end: number): void
        }
        const start = area.value.indexOf(text)
        if (start < 0) throw Error('Fixture diff missing')
        area.focus()
        area.setSelectionRange(start, start + text.length)
        return { start, end: start + text.length, text }
      }, literal)
      await expect.poll(readDiffSelection).toEqual(expected)
      return expected
    }
    const prepare = scoped.getByRole('button', { name: 'Prepare selected diff for Review' })
    const preview = second.page.getByRole('alertdialog', { name: 'Selected diff for a new Review' })
    const firstSelection = await selectDiff()
    await prepare.press('Enter')
    await expect(preview.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await expect.poll(readDiffSelection).toEqual(firstSelection)
    expect(await preview.getByLabel('Exact selected diff').textContent()).toBe(literal)
    await second.page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await expect(prepare).toBeFocused()
    await expect(task).toHaveValue('')
    const secondSelection = await selectDiff()
    await prepare.press('Enter')
    await expect(preview).toBeVisible()
    expect(await preview.getByLabel('Exact selected diff').textContent()).toBe(literal)
    await expect.poll(readDiffSelection).toEqual(secondSelection)
    await preview.getByRole('button', { name: 'Put in Review draft' }).click()
    await expect(task).toHaveValue(literal)
    await expect(agent.getByRole('combobox', { name: 'Session' }).getByRole('option')).toHaveCount(
      1,
    )
    await expect(agent.getByRole('button', { name: 'Send task' })).toBeDisabled()
    // The existing handoff was only a local Review draft. Clear it before exercising a
    // separate Local file draft in the same already-open, nonpackaged Linux workbench.
    await task.fill('')
    await expect(task).toHaveValue('')
    await exerciseLinuxWorkspaceFoundation(second.app, second.page, root)
    expect(
      [main, a, b].map((folder) => ({
        status: git(folder, 'status', '--porcelain=v1'),
        stagedBlob: git(folder, 'rev-parse', ':edit.txt'),
      })),
    ).toEqual(states)
    await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
    await rm(root, { recursive: true, force: true, maxRetries: 10 })
  }
})
