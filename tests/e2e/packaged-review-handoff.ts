import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { CONNECTED } from './support.ts'
import { exercisePackagedTaskReviewHandoff } from './packaged-task-review-handoff.ts'

type LaunchPackaged = (
  staged: string,
  fresh: string,
  home: string,
  profile: string,
) => Promise<ElectronApplication>

export function registerPackagedReviewHandoffSmoke(launch: LaunchPackaged) {
  test('staged Windows copies an explicitly selected local draft into empty Review without a call', async () => {
    const staged = process.env.BRASKIT_STAGED_WINDOWS
    test.skip(
      process.platform !== 'win32' || !staged,
      'The Windows staging job provides the package',
    )
    if (!staged) throw Error('Expected a staged Windows package')
    test.setTimeout(90_000)
    const fresh = await mkdtemp(join(tmpdir(), 'braskit-handoff-smoke-'))
    const folder = join(fresh, 'Handoff project')
    const file = join(fresh, 'private fixture.txt')
    const selected = '  <selected>  '
    const original = selected + '\r\nnot selected \uD83D\uDE00'
    let app: ElectronApplication | undefined
    try {
      await mkdir(folder)
      await writeFile(file, original)
      app = await launch(staged, fresh, join(fresh, 'home'), join(fresh, 'profile'))
      expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
      const page = await app.firstWindow()
      await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
      // The fresh package's own loopback only. Count call envelopes; do not retain
      // or print any frame, token, prompt, or connection URL.
      let calls = 0
      page.on('websocket', (socket) => {
        if (!/^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(socket.url())) return
        socket.on('framesent', ({ payload }) => {
          if (typeof payload === 'string' && /"type"\s*:\s*"call"/.test(payload)) calls++
        })
      })
      await page.reload()
      await expect(page.locator(CONNECTED)).toBeVisible()
      const tools = page.getByRole('navigation', { name: 'Workbench tools' })
      await tools.getByRole('button', { name: 'Projects' }).click()
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, folder)
      await page
        .getByTestId('panel-projects')
        .getByRole('button', { name: 'Add project…', exact: true })
        .click()
      await expect(page.getByTestId('panel-projects').getByTestId('project-row')).toHaveAttribute(
        'data-inspection',
        'ok',
      )
      const picker = page.getByRole('combobox', { name: 'Workbench project' })
      const projectOption = picker.getByRole('option', { name: 'Handoff project', exact: true })
      await expect(projectOption).toBeEnabled()
      await picker.selectOption({ label: 'Handoff project' })
      // The toolbar appears only after this scoped workbench restores its layout.
      // The standard preset has separate Projects and Server groups. Explicitly choose
      // both tab groups: opening two center panels into one active group hides the first.
      await expect(tools).toBeVisible()
      const projects = page.getByTestId('panel-projects')
      const server = page.getByTestId('panel-server')
      await expect(projects).toBeVisible()
      await expect(server).toBeVisible()
      const projectsGroup = page.locator('.dv-groupview').filter({ has: projects })
      const serverGroup = page.locator('.dv-groupview').filter({ has: server })
      await expect(projectsGroup).toHaveCount(1)
      await expect(serverGroup).toHaveCount(1)
      await expect(projectsGroup.getByTestId('panel-server')).toHaveCount(0)
      await projectsGroup
        .locator('.dv-tab')
        .filter({ hasText: /^Projects$/ })
        .click()
      await tools.getByRole('button', { name: 'Review chat' }).click()
      const agent = page.getByTestId('panel-agent')
      const task = agent.getByRole('textbox', { name: 'Paste text and describe what to review' })
      await expect(task).toHaveValue('')
      await expect(agent.getByRole('status')).toContainText('Not configured on this server')
      await expect(agent).toBeVisible()
      await expect(server).toBeVisible()
      await serverGroup
        .locator('.dv-tab')
        .filter({ hasText: /^Server$/ })
        .click()
      await tools.getByRole('button', { name: 'Local file' }).click()
      const local = page.getByTestId('panel-local-file')
      await expect(agent).toBeVisible()
      await expect(local).toBeVisible()
      await expect(task).toHaveValue('')
      await expect.poll(() => calls).toBeGreaterThan(0)
      const before = calls
      const chooser = page.waitForEvent('filechooser')
      await local.getByLabel('Choose local text files').click()
      await (await chooser).setFiles(file)
      const draft = local.getByRole('textbox', { name: 'Local draft' })
      await expect(draft).toHaveValue(original.replace(/\r\n/g, '\n'))
      async function selection() {
        // The modal hides background roles; read only this panel's sole textarea.
        return local.locator('textarea').evaluate((node) => {
          const input = node as unknown as {
            selectionStart: number
            selectionEnd: number
            value: string
          }
          const { selectionStart: start, selectionEnd: end } = input
          return { start, end, text: input.value.slice(start, end) }
        })
      }
      async function select() {
        await draft.focus()
        await expect(draft).toBeFocused()
        await draft.press('Control+Home')
        await expect.poll(selection).toEqual({ start: 0, end: 0, text: '' })
        for (let i = 0; i < selected.length; i++) await draft.press('Shift+ArrowRight')
        await expect.poll(selection).toEqual({ start: 0, end: selected.length, text: selected })
      }
      const prepare = local.getByRole('button', { name: 'Prepare selected text for Review' })
      const preview = page.getByRole('alertdialog', { name: 'Selected text for a new Review' })
      await select()
      await prepare.press('Enter')
      await expect(preview).toBeVisible()
      await expect(preview.getByRole('button', { name: 'Cancel' })).toBeFocused()
      expect(await preview.getByLabel('Exact selected text').textContent()).toBe(selected)
      expect(await preview.textContent()).not.toContain('private fixture.txt')
      expect(await preview.textContent()).not.toContain('not selected')
      await page.keyboard.press('Escape')
      await expect(preview).toHaveCount(0)
      await expect(prepare).toBeFocused()
      await expect(task).toHaveValue('')
      await select()
      await prepare.click()
      await expect(preview).toBeVisible()
      expect(await preview.getByLabel('Exact selected text').textContent()).toBe(selected)
      expect(await preview.textContent()).not.toContain('private fixture.txt')
      expect(await preview.textContent()).not.toContain('not selected')
      await expect.poll(selection).toEqual({ start: 0, end: selected.length, text: selected })
      await preview.getByRole('button', { name: 'Put in Review draft' }).click()
      await expect(preview).toHaveCount(0)
      await expect(task).toHaveValue(selected)
      await expect(draft).toHaveValue(original.replace(/\r\n/g, '\n'))
      await expect(
        agent.getByRole('combobox', { name: 'Session' }).getByRole('option'),
      ).toHaveCount(1)
      await expect(agent.getByRole('button', { name: 'Send task' })).toBeDisabled()
      expect(calls).toBe(before)
      expect(await readFile(file, 'utf8')).toBe(original)
      await picker.selectOption({ value: '' })
      const discard = page.getByRole('alertdialog', { name: 'Switch workbench?' })
      await expect(discard).toBeVisible()
      await discard.getByRole('button', { name: 'Stay here' }).click()
      await expect(task).toHaveValue(selected)
      expect(calls).toBe(before)
      // Dockview may unmount the hidden Server panel. Derive the group from the
      // currently visible Local file panel instead of the earlier Server locator.
      await expect(local).toBeVisible()
      const localGroup = page.locator('.dv-groupview').filter({ has: local })
      await expect(localGroup).toHaveCount(1)
      await exercisePackagedTaskReviewHandoff(
        app,
        page,
        tools,
        agent,
        task,
        localGroup,
        () => calls,
      )
    } finally {
      await app?.close().catch(() => {})
      await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
    }
  })
}
