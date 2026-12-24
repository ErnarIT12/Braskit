import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import type { WebContents } from 'electron'
import { launchParallelCodingFixture } from './agent-server.ts'
import { CONNECTED } from './support.ts'

type Launch = (
  staged: string,
  fresh: string,
  home: string,
  profile: string,
) => Promise<ElectronApplication>

export function registerPackagedParallelCodingSmoke(launch: Launch) {
  test('staged Windows two actual coding workers overlap and only chosen proposal can apply', async () => {
    const staged = process.env.BRASKIT_STAGED_WINDOWS
    test.skip(
      process.platform !== 'win32' || !staged,
      'The Windows staging job provides the package',
    )
    if (!staged) throw Error('Expected a staged Windows package')
    test.setTimeout(120_000)
    const fresh = await mkdtemp(join(tmpdir(), 'braskit-parallel-coding-'))
    const raw = '<old>\r\nuntouched 😀\r\nlast line'
    const changed = 'updated <b>\r\nuntouched 😀\r\nlast line'
    const normalized = (value: string) => value.replace(/\r\n/g, '\n')
    const folder = join(fresh, 'Synthetic parallel project')
    const source = join(folder, 'source.txt')
    const other = join(fresh, 'Synthetic other project')
    const copies = [join(fresh, 'proposal-copy.txt'), join(fresh, 'undo-copy.txt')]
    let app: ElectronApplication | undefined
    let fixture: Awaited<ReturnType<typeof launchParallelCodingFixture>> | undefined
    try {
      await mkdir(folder)
      await mkdir(other)
      await writeFile(source, raw)
      fixture = await launchParallelCodingFixture(join(fresh, 'source-fixture'))
      app = await launch(staged, fresh, join(fresh, 'packaged-home'), join(fresh, 'profile'))
      expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
      const page = await app.firstWindow()
      await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
      const ownSocket = page.waitForEvent('websocket', {
        predicate: (socket) => /^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(socket.url()),
      })
      await page.reload()
      const relay = await fixture.route(page, (await ownSocket).url())
      await page.reload()
      await expect(page.locator(CONNECTED)).toBeVisible()
      await expect.poll(() => relay.welcomes).toBe(1)
      const tools = page.getByRole('navigation', { name: 'Workbench tools' })
      await tools.getByRole('button', { name: 'Projects', exact: true }).click()
      const projects = page.getByTestId('panel-projects')
      await app.evaluate(({ dialog }, selected) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
      }, folder)
      await projects.getByRole('button', { name: 'Add project…' }).first().click()
      await expect(
        projects.getByTestId('project-row').filter({ hasText: 'Synthetic parallel project' }),
      ).toHaveAttribute('data-inspection', 'ok')
      await app.evaluate(({ dialog }, selected) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
      }, other)
      await projects.getByRole('button', { name: 'Add project…' }).first().click()
      await expect(
        projects.getByTestId('project-row').filter({ hasText: 'Synthetic other project' }),
      ).toHaveAttribute('data-inspection', 'ok')
      const picker = page.getByRole('combobox', { name: 'Workbench project' })
      await picker.selectOption({ label: 'Synthetic parallel project' })
      await expect(picker.locator('option:checked')).toHaveText('Synthetic parallel project')
      const serverPanel = page.getByTestId('panel-server')
      await expect(projects).toBeVisible()
      await expect(serverPanel).toBeVisible()
      const projectsGroup = page.locator('.dv-groupview').filter({ has: projects })
      const serverGroup = page.locator('.dv-groupview').filter({ has: serverPanel })
      await projectsGroup
        .locator('.dv-tab')
        .filter({ hasText: /^Projects$/ })
        .click()
      await tools.getByRole('button', { name: 'Runs', exact: true }).click()
      const runs = page.getByTestId('panel-runs')
      await expect(runs).toBeVisible()
      await serverGroup
        .locator('.dv-tab')
        .filter({ hasText: /^Server$/ })
        .click()
      await tools.getByRole('button', { name: 'Local file', exact: true }).click()
      const local = page.getByTestId('panel-local-file')
      await expect(runs).toBeVisible()
      await expect(local).toBeVisible()
      await runs.getByRole('combobox', { name: 'Run view' }).selectOption({ label: 'Parallel' })
      const refresh = runs.getByRole('button', { name: 'Refresh run status' })
      const pairStatus = runs.getByRole('status', { name: 'Draft Coding run status' })
      const runA = runs.getByRole('status', { name: 'Worker A status' })
      const runB = runs.getByRole('status', { name: 'Worker B status' })
      expect(relay.parallelStatusReads).toBe(0)
      await refresh.click()
      await expect(pairStatus).toContainText('No active pair is reported')
      const win = await app.browserWindow(page)
      const gate = await win.evaluateHandle((win, paths) => {
        const state = { armed: 0, count: 0, result: 'waiting' }
        const contents: WebContents = win.webContents
        contents.session.on('will-download', (event, item, source) => {
          state.count++
          if (
            state.armed !== state.count ||
            state.count > paths.length ||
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
      await (await chooser).setFiles(source)
      const draft = local.getByRole('textbox', { name: 'Local draft', exact: true })
      await expect(draft).toHaveValue(normalized(raw))
      await draft.focus()
      await draft.press('Control+Home')
      for (let i = 0; i < 5; i++) await draft.press('Shift+ArrowRight')
      expect(
        await draft.evaluate((node) => {
          const area = node as unknown as {
            value: string
            selectionStart: number
            selectionEnd: number
          }
          return [
            area.selectionStart,
            area.selectionEnd,
            area.value.slice(area.selectionStart, area.selectionEnd),
          ]
        }),
      ).toEqual([0, 5, '<old>'])
      await local.getByRole('button', { name: 'Compare two coding proposals', exact: true }).click()
      const pair = local.getByRole('region', { name: 'Compare two coding proposals', exact: true })
      const a = pair.getByRole('region', { name: 'Worker A', exact: true })
      const b = pair.getByRole('region', { name: 'Worker B', exact: true })
      const start = pair.getByRole('button', { name: 'Start both workers', exact: true })
      await expect(start).toBeVisible()
      await expect(start).toBeDisabled()
      await a
        .getByRole('textbox', { name: 'Worker A coding instruction', exact: true })
        .fill('Refactor the selected expression')
      await b
        .getByRole('textbox', { name: 'Worker B coding instruction', exact: true })
        .fill('Simplify the selected expression')
      await a
        .getByRole('checkbox', {
          name: 'I approve both Worker A API requests and this exact selection.',
          exact: true,
        })
        .check()
      await expect(start).toBeDisabled()
      await b
        .getByRole('checkbox', {
          name: 'I approve both Worker B API requests and this exact selection.',
          exact: true,
        })
        .check()
      await expect(start).toBeEnabled()
      expect(fixture.observedCalls).toEqual([])
      await start.click()
      const calls = () => fixture!.observedCalls.map((mark) => mark.slot + ':' + mark.stage).sort()
      // Both actual injected HTTP requests must start before either is permitted to settle.
      await expect.poll(calls).toEqual(['a:read', 'b:read'])
      await refresh.click()
      await expect(runA).toHaveText('Instruction request')
      await expect(runB).toHaveText('Instruction request')
      await runs
        .getByRole('combobox', { name: 'Run view' })
        .selectOption({ label: 'Across projects' })
      expect(relay.codingOverviewReads).toBe(0)
      const overview = runs.getByRole('region', { name: 'Across-project coding status' })
      const shown = overview.getByRole('list', { name: 'Shown registered projects' })
      const activeRow = shown
        .getByRole('listitem')
        .filter({ hasText: 'Synthetic parallel project' })
      const otherRow = shown.getByRole('listitem').filter({ hasText: 'Synthetic other project' })
      await expect(activeRow).toContainText('Not checked')
      await expect(otherRow).toContainText('Not checked')
      await overview.getByRole('button', { name: 'Check shown projects' }).click()
      await expect(
        activeRow.getByText('Worker A: Instruction request', { exact: true }),
      ).toBeVisible()
      await expect(
        activeRow.getByText('Worker B: Instruction request', { exact: true }),
      ).toBeVisible()
      await expect(otherRow).toContainText('No own pair reported')
      expect(relay.codingOverviewReads).toBe(1)
      expect(calls()).toEqual(['a:read', 'b:read'])
      await runs.getByRole('combobox', { name: 'Run view' }).selectOption({ label: 'Parallel' })
      await expect(draft).toHaveValue(normalized(raw))
      fixture.release('b', 'read')
      fixture.release('a', 'read')
      const continueA = a.getByRole('button', { name: 'Continue Worker A', exact: true })
      const continueB = b.getByRole('button', { name: 'Continue Worker B', exact: true })
      await expect(continueA).toBeVisible()
      await expect(continueB).toBeVisible()
      await refresh.click()
      await expect(runA).toHaveText('Awaiting your confirmation')
      await expect(runB).toHaveText('Awaiting your confirmation')
      await expect(
        a
          .getByRole('region', { name: 'Measured API tokens' })
          .getByRole('row', { name: /Instruction request/ })
          .getByRole('cell'),
      ).toHaveText(['11', '2'])
      await expect(
        b
          .getByRole('region', { name: 'Measured API tokens' })
          .getByRole('row', { name: /Instruction request/ })
          .getByRole('cell'),
      ).toHaveText(['31', '5'])
      await continueA.click()
      await expect.poll(calls).toEqual(['a:proposal', 'a:read', 'b:read'])
      await continueB.click()
      await expect.poll(calls).toEqual(['a:proposal', 'a:read', 'b:proposal', 'b:read'])
      await refresh.click()
      await expect(runA).toHaveText('Proposal request')
      await expect(runB).toHaveText('Proposal request')
      fixture.release('b', 'proposal')
      const candidateB = b.getByRole('region', {
        name: 'Worker B proposed replacement',
        exact: true,
      })
      await expect(candidateB).toHaveText('updated <b>')
      const chooseB = b.getByRole('button', { name: 'Choose Worker B proposal', exact: true })
      await expect(chooseB).toBeDisabled()
      fixture.release('a', 'proposal')
      await expect(
        a.getByRole('region', { name: 'Worker A proposed replacement', exact: true }),
      ).toHaveText('updated <a>')
      await expect(chooseB).toBeEnabled()
      await expect(
        a
          .getByRole('region', { name: 'Measured API tokens' })
          .getByRole('row', { name: /Both requests/ })
          .getByRole('cell'),
      ).toHaveText(['30', '6'])
      await expect(
        b
          .getByRole('region', { name: 'Measured API tokens' })
          .getByRole('row', { name: /Both requests/ })
          .getByRole('cell'),
      ).toHaveText(['38', '8'])
      await refresh.click()
      await expect(pairStatus).toContainText('No active pair is reported')
      expect(relay.parallelStatusReads).toBe(5)
      expect(relay.codingOverviewReads).toBe(1)
      await expect(draft).toHaveValue(normalized(raw))
      expect(await gate.evaluate((s) => s.count)).toBe(0)
      await chooseB.click()
      const apply = pair.getByRole('button', {
        name: 'Apply chosen proposal to local draft',
        exact: true,
      })
      await expect(apply).toBeVisible()
      await expect(draft).toHaveValue(normalized(raw))
      await apply.click()
      await expect(pair).toHaveCount(0)
      await expect(draft).toHaveValue(normalized(changed))
      const undo = local.getByRole('button', { name: 'Undo proposed replacement', exact: true })
      await expect(undo).toBeVisible()
      async function download(number: number, expected: string) {
        await gate.evaluate((s, n) => {
          s.armed = n
          s.result = 'waiting'
        }, number)
        await local.getByRole('button', { name: 'Download draft copy (.txt)', exact: true }).click()
        await expect.poll(() => gate.evaluate((s) => s.result)).toBe('completed')
        expect(await readFile(copies[number - 1]!)).toEqual(Buffer.from(expected, 'utf8'))
      }
      await download(1, changed)
      await undo.click()
      await expect(draft).toHaveValue(normalized(raw))
      await download(2, raw)
      await expect(undo).toHaveCount(0)
      expect(await gate.evaluate((s) => s.count)).toBe(2)
      expect(calls()).toEqual(['a:proposal', 'a:read', 'b:proposal', 'b:read'])
      expect(fixture.unexpectedSolo).toBe(0)
      expect(relay.parallelStarts).toBe(1)
      expect(relay.parallelAdvances).toBe(2)
      expect(relay.parallelCancels).toBe(0)
      expect(relay.codingStarts).toBe(0)
      expect(relay.codingAdvances).toBe(0)
      expect(relay.agentSendCalls).toBe(0)
      expect(relay.originalCalls).toBe(0)
      expect(await readFile(source, 'utf8')).toBe(raw)
    } finally {
      await app?.close().catch(() => {})
      await fixture?.close()
      await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
    }
  })
}
