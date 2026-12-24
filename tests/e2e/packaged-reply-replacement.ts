import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import type { WebContents } from 'electron'

function readSelection(input: Locator) {
  return input.evaluate((node) => {
    const area = node as unknown as {
      value: string
      selectionStart: number
      selectionEnd: number
    }
    return {
      start: area.selectionStart,
      end: area.selectionEnd,
      text: area.value.slice(area.selectionStart, area.selectionEnd),
    }
  })
}

async function selectPrefix(input: Locator, text: string) {
  await input.focus()
  await input.press('Control+Home')
  await expect.poll(() => readSelection(input)).toEqual({ start: 0, end: 0, text: '' })
  for (let i = 0; i < text.length; i++) await input.press('Shift+ArrowRight')
  await expect.poll(() => readSelection(input)).toEqual({ start: 0, end: text.length, text })
}

async function selectReadonlyPrefix(input: Locator, text: string) {
  // Chromium's read-only caret did not move via the editor's Shift+Arrow sequence.
  // Establish the real native selection, not a simulated offer or provider response.
  await input.focus()
  await expect(input).toBeFocused()
  await input.evaluate((node, prefix) => {
    const area = node as unknown as {
      value: string
      readOnly: boolean
      setSelectionRange(start: number, end: number): void
      ownerDocument: {
        createEvent(type: string): {
          initEvent(type: string, bubbles: boolean, cancelable: boolean): void
        }
      }
      dispatchEvent(event: unknown): boolean
    }
    if (!area.readOnly || !area.value.startsWith(prefix))
      throw Error('Expected the immutable fixture reply')
    area.setSelectionRange(0, prefix.length)
    const event = area.ownerDocument.createEvent('Event')
    event.initEvent('select', true, false)
    area.dispatchEvent(event)
  }, text)
  await expect.poll(() => readSelection(input)).toEqual({ start: 0, end: text.length, text })
}

/** The packaged renderer uses the actual completed reply from the existing synthetic fixture. */
export async function exercisePackagedReplyReplacement(options: {
  app: ElectronApplication
  page: Page
  folder: string
  projectName: string
  sessionId: string
  answer: string
  noNewSends(): void
  renameCalls(): number
}) {
  const { app, page, folder, projectName, sessionId, answer, noNewSends, renameCalls } = options
  const old = '<old>'
  const next = 'Deterministic reply'
  const original = old + '\r\nuntouched 😀\r\nlast line'
  const changed = next + original.slice(old.length)
  const file = join(folder, 'replacement-source.txt')
  const copies = [join(folder, 'replacement-copy.txt'), join(folder, 'undo-copy.txt')]
  await writeFile(file, original)
  expect(answer.startsWith(next)).toBe(true)

  const picker = page.getByRole('combobox', { name: 'Workbench project' })
  const tools = page.getByRole('navigation', { name: 'Workbench tools' })
  const discard = page.getByRole('alertdialog', { name: 'Switch workbench?' })
  await picker.selectOption({ label: projectName })
  await expect(picker.locator('option:checked')).toHaveText(projectName)
  await expect(tools).toBeVisible()
  const projects = page.getByTestId('panel-projects')
  const server = page.getByTestId('panel-server')
  // Existing standard preset: keep both panels visible by placing them in separate groups.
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
  await expect(
    agent.getByRole('combobox', { name: 'Choose a project' }).locator('option:checked'),
  ).toContainText(projectName)
  await agent.getByRole('combobox', { name: 'Session', exact: true }).selectOption(sessionId)
  await expect(agent.getByRole('log').getByText(answer, { exact: true })).toBeVisible()
  await expect(agent.getByRole('button', { name: 'Select reply text', exact: true })).toBeVisible()
  const sessionPicker = agent.getByRole('combobox', { name: 'Session', exact: true })
  const oldLabel = await sessionPicker.locator('option:checked').textContent()
  const draftTask = agent.getByRole('textbox', { name: 'Paste text and describe what to review' })
  await draftTask.fill('Unsent rename draft')
  const beforeRename = renameCalls()
  await agent.getByRole('button', { name: 'Rename session', exact: true }).click()
  await agent
    .getByRole('textbox', { name: 'Session name', exact: true })
    .fill('Named completed synthetic review')
  await agent.getByRole('button', { name: 'Cancel rename', exact: true }).click()
  await expect(sessionPicker.locator('option:checked')).toHaveText(oldLabel ?? '')
  await expect(draftTask).toHaveValue('Unsent rename draft')
  expect(renameCalls()).toBe(beforeRename)
  await agent.getByRole('button', { name: 'Rename session', exact: true }).click()
  await agent
    .getByRole('textbox', { name: 'Session name', exact: true })
    .fill('Named completed synthetic review')
  await agent.getByRole('button', { name: 'Save name', exact: true }).click()
  await expect(sessionPicker.locator('option:checked')).toHaveText(
    'Named completed synthetic review',
  )
  await expect(sessionPicker).toHaveValue(sessionId)
  await expect(agent.getByRole('log').getByText(answer, { exact: true })).toBeVisible()
  await expect(draftTask).toHaveValue('Unsent rename draft')
  expect(renameCalls()).toBe(beforeRename + 1)
  noNewSends()
  await draftTask.fill('')
  await serverGroup
    .locator('.dv-tab')
    .filter({ hasText: /^Server$/ })
    .click()
  await tools.getByRole('button', { name: 'Local file' }).click()
  const local = page.getByTestId('panel-local-file')
  await expect(agent).toBeVisible()
  await expect(local).toBeVisible()
  noNewSends()

  // Restrict downloads to exactly two explicitly armed source-window blob copies.
  const win = await app.browserWindow(page)
  const gate = await win.evaluateHandle((win, paths) => {
    const state = { armed: 0, count: 0, result: 'waiting' }
    const contents: WebContents = win.webContents
    contents.session.on('will-download', (event, item, source) => {
      state.count++
      if (
        state.armed !== state.count ||
        !paths[state.count - 1] ||
        source !== contents ||
        !item.getURL().startsWith('blob:') ||
        item.getFilename() !== 'braskit-draft.txt'
      ) {
        event.preventDefault()
        state.result = 'unexpected'
        return
      }
      item.setSavePath(paths[state.count - 1]!)
      item.once('done', (_event, result) => {
        state.result = result
      })
    })
    return state
  }, copies)
  const chooser = page.waitForEvent('filechooser')
  await local.getByLabel('Choose local text files').click()
  await (await chooser).setFiles(file)
  const draft = local.getByRole('textbox', { name: 'Local draft' })
  const normalized = (value: string) => value.replace(/\r\n/g, '\n')
  await expect(draft).toHaveValue(normalized(original))
  await selectPrefix(draft, old)
  await local.getByRole('button', { name: 'Choose replacement target', exact: true }).click()
  const armed = local.getByRole('button', { name: 'Cancel replacement target', exact: true })
  await expect(armed).toBeVisible()
  await agent.getByRole('button', { name: 'Select reply text', exact: true }).click()
  const reply = agent.getByRole('textbox', { name: 'Reply text (read-only)' })
  await expect(reply).toHaveValue(answer)
  await expect(reply).toHaveAttribute('readonly', '')
  const trigger = agent.getByRole('button', { name: 'Preview local replacement', exact: true })
  const preview = page.getByRole('alertdialog', { name: 'Replace selected local draft text?' })
  async function openPreview() {
    await selectReadonlyPrefix(reply, next)
    await trigger.click()
    await expect(preview).toBeVisible()
    await expect(preview.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
    await expect(
      preview.getByText('Draft: 1. replacement-source.txt', { exact: true }),
    ).toBeVisible()
    expect(
      await preview
        .getByRole('region', {
          name: 'Selected draft text (' + old.length + ' UTF-16 units)',
          exact: true,
        })
        .textContent(),
    ).toBe(old)
    expect(
      await preview
        .getByRole('region', {
          name: 'Selected reply text (' + next.length + ' UTF-16 units)',
          exact: true,
        })
        .textContent(),
    ).toBe(next)
    expect(await preview.textContent()).not.toContain('untouched 😀')
    expect(await preview.textContent()).not.toContain(answer)
    // Modal hides background accessibility roles; inspect the local panel's sole textarea.
    await expect(local.locator('textarea')).toHaveValue(normalized(original))
  }
  await openPreview()
  await preview.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(armed).toBeVisible()
  await expect(draft).toHaveValue(normalized(original))
  noNewSends()
  await openPreview()
  await preview.getByRole('button', { name: 'Apply to local draft', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(armed).toHaveCount(0)
  await expect(draft).toHaveValue(normalized(changed))
  await expect(
    local.getByText('Proposed replacement applied to the local draft only.'),
  ).toBeVisible()
  const undo = local.getByRole('button', { name: 'Undo proposed replacement', exact: true })
  await expect(undo).toBeVisible()
  noNewSends()

  await picker.selectOption({ value: '' })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Stay here', exact: true }).click()
  await expect(picker.locator('option:checked')).toHaveText(projectName)
  await expect(draft).toHaveValue(normalized(changed))

  const download = local.getByRole('button', { name: 'Download draft copy (.txt)', exact: true })
  async function verifyDownload(number: number, expected: string) {
    expect(await gate.evaluate((s) => s.count)).toBe(number - 1)
    await gate.evaluate((s, number) => {
      s.armed = number
      s.result = 'waiting'
    }, number)
    await download.click()
    await expect.poll(() => gate.evaluate((s) => s.result)).toBe('completed')
    expect(await readFile(copies[number - 1]!)).toEqual(Buffer.from(expected, 'utf8'))
    expect(await readFile(file)).toEqual(Buffer.from(original, 'utf8'))
  }
  await verifyDownload(1, changed)
  await undo.click()
  await expect(undo).toHaveCount(0)
  await expect(draft).toHaveValue(normalized(original))
  await verifyDownload(2, original)
  expect(await gate.evaluate((s) => s.count)).toBe(2)
  noNewSends()

  // Undo restored a clean draft; no discard prompt on return to the shared workbench.
  await picker.selectOption({ value: '' })
  await expect(picker).toHaveValue('')
  await expect(discard).toHaveCount(0)
  await page
    .locator('.dv-tab')
    .filter({ hasText: /^Agent$/ })
    .click()
  await expect(agent).toBeVisible()
  noNewSends()
}
