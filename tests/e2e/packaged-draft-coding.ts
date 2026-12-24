import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import type { WebContents } from 'electron'
import { launchDraftCodingFixture } from './agent-server.ts'
import { CONNECTED } from './support.ts'

type Launch = (
  staged: string,
  fresh: string,
  home: string,
  profile: string,
) => Promise<ElectronApplication>

export function registerPackagedDraftCodingSmoke(launch: Launch) {
  for (const mode of ['complete', 'cancel'] as const) {
    test('staged Windows bounded Draft Coding ' + mode, async () => {
      const staged = process.env.BRASKIT_STAGED_WINDOWS
      test.skip(
        process.platform !== 'win32' || !staged,
        'The Windows staging job provides the package',
      )
      if (!staged) throw Error('Expected a staged Windows package')
      test.setTimeout(120_000)
      const fresh = await mkdtemp(join(tmpdir(), 'braskit-coding-'))
      const raw = '<old>\r\nuntouched 😀\r\nlast line'
      const changed = 'updated <b>\r\nuntouched 😀\r\nlast line'
      const normalized = (text: string) => text.replace(/\r\n/g, '\n')
      const folder = join(fresh, 'Synthetic coding project')
      const source = join(folder, 'source.txt')
      const copies = [join(fresh, 'proposal-copy.txt'), join(fresh, 'undo-copy.txt')]
      let app: ElectronApplication | undefined
      let fixture: Awaited<ReturnType<typeof launchDraftCodingFixture>> | undefined
      try {
        await mkdir(folder)
        await writeFile(source, raw)
        fixture = await launchDraftCodingFixture(join(fresh, 'source-fixture'))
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
        const row = projects
          .getByTestId('project-row')
          .filter({ hasText: 'Synthetic coding project' })
        await expect(row).toHaveAttribute('data-inspection', 'ok')
        const picker = page.getByRole('combobox', { name: 'Workbench project' })
        await picker.selectOption({ label: 'Synthetic coding project' })
        await expect(picker.locator('option:checked')).toHaveText('Synthetic coding project')
        // Keep the monitor and the selected local draft in separate visible groups.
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
        const runStatus = runs.getByRole('status', { name: 'Draft Coding run status' })
        const refresh = runs.getByRole('button', { name: 'Refresh run status' })
        expect(relay.codingStatusReads).toBe(0)
        await refresh.click()
        await expect(runStatus).toContainText('No active run is reported')
        expect(relay.codingStatusReads).toBe(1)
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
        await local.getByRole('button', { name: 'Draft Coding (API)', exact: true }).click()
        const card = local.getByRole('region', { name: 'Draft Coding (API)', exact: true })
        const run = card.getByRole('button', { name: 'Run task', exact: true })
        await expect(run).toBeVisible()
        const usage = card.getByRole('region', { name: 'Measured API tokens' })
        await expect(usage).toHaveCount(0)
        await expect(
          card.getByRole('region', { name: 'Exact approved draft selection', exact: true }),
        ).toHaveText('<old>')
        expect(await card.textContent()).not.toContain('untouched')
        expect(fixture.observedCalls).toEqual([])
        expect(relay.codingStarts).toBe(0)
        await expect(run).toBeDisabled()
        await card
          .getByRole('textbox', { name: 'Coding instruction', exact: true })
          .fill('Replace only the selected expression')
        await expect(run).toBeDisabled()
        await card
          .getByRole('checkbox', {
            name: 'I approve both API requests and this exact selection.',
            exact: true,
          })
          .check()
        await expect(run).toBeEnabled()
        expect(fixture.observedCalls).toEqual([])
        if (mode === 'cancel') {
          await runs.getByRole('button', { name: 'Follow run', exact: true }).click()
          await expect(
            runs.getByRole('button', { name: 'Stop following', exact: true }),
          ).toBeVisible()
          await expect.poll(() => relay.codingStatusReads).toBeGreaterThanOrEqual(2)
          await expect(runStatus).toContainText('No active run is reported')
          expect(fixture.observedCalls).toEqual([])
        }
        await run.click()
        const advance = card.getByRole('button', { name: 'Continue to proposal', exact: true })
        await expect(advance).toBeVisible()
        await expect(
          usage.getByRole('row', { name: /Instruction request/ }).getByRole('cell'),
        ).toHaveText(['11', '2'])
        await expect(
          usage.getByRole('row', { name: /Proposal request/ }).getByRole('cell'),
        ).toHaveText(['Not completed yet', 'Not completed yet'])
        await expect(
          usage.getByRole('row', { name: /Both requests/ }).getByRole('cell'),
        ).toHaveText(['Unavailable', 'Unavailable'])
        await expect.poll(() => fixture!.observedCalls).toEqual([{ call: 1, stage: 'read' }])
        expect(relay.codingStarts).toBe(1)
        expect(relay.codingAdvances).toBe(0)
        if (mode === 'complete') await refresh.click()
        await expect(runStatus).toContainText('waiting for your Continue action')
        await expect(runs.locator('[aria-current="step"]')).toHaveText('Your confirmation')
        if (mode === 'complete') expect(relay.codingStatusReads).toBe(2)
        else expect(relay.codingStatusReads).toBeGreaterThanOrEqual(3)
        expect(await runs.textContent()).not.toContain('Replace only the selected expression')
        expect(await runs.textContent()).not.toContain('<old>')
        expect(await runs.textContent()).not.toContain('source.txt')
        await expect(draft).toHaveValue(normalized(raw))
        expect(await gate.evaluate((s) => s.count)).toBe(0)
        if (mode === 'cancel') {
          await card.getByRole('button', { name: 'Cancel coding run', exact: true }).click()
          await expect(card).toHaveCount(0)
          await expect.poll(() => relay.codingCancels).toBe(1)
          expect(fixture.observedCalls).toEqual([{ call: 1, stage: 'read' }])
          expect(relay.codingAdvances).toBe(0)
          await expect(draft).toHaveValue(normalized(raw))
          expect(await gate.evaluate((s) => s.count)).toBe(0)
        } else {
          await advance.click()
          const apply = card.getByRole('button', {
            name: 'Apply coding proposal to local draft',
            exact: true,
          })
          await expect(apply).toBeVisible()
          await expect(
            usage.getByRole('row', { name: /Proposal request/ }).getByRole('cell'),
          ).toHaveText(['19', '4'])
          await expect(
            usage.getByRole('row', { name: /Both requests/ }).getByRole('cell'),
          ).toHaveText(['30', '6'])
          const old = card.getByRole('region', { name: 'Selected draft text', exact: true })
          const proposal = card.getByRole('region', {
            name: 'Proposed replacement text',
            exact: true,
          })
          await expect(old).toHaveText('<old>')
          await expect(proposal).toHaveText('updated <b>')
          await expect(proposal.locator('b')).toHaveCount(0)
          await expect
            .poll(() => fixture!.observedCalls)
            .toEqual([
              { call: 1, stage: 'read' },
              { call: 2, stage: 'proposal' },
            ])
          await expect(draft).toHaveValue(normalized(raw))
          expect(await gate.evaluate((s) => s.count)).toBe(0)
          await apply.click()
          await expect(draft).toHaveValue(normalized(changed))
          const undo = local.getByRole('button', { name: 'Undo proposed replacement', exact: true })
          await expect(undo).toBeVisible()
          async function download(number: number, expected: string) {
            await gate.evaluate((s, n) => {
              s.armed = n
              s.result = 'waiting'
            }, number)
            await local
              .getByRole('button', { name: 'Download draft copy (.txt)', exact: true })
              .click()
            await expect.poll(() => gate.evaluate((s) => s.result)).toBe('completed')
            expect(await readFile(copies[number - 1]!)).toEqual(Buffer.from(expected, 'utf8'))
          }
          await download(1, changed)
          await undo.click()
          await expect(draft).toHaveValue(normalized(raw))
          await download(2, raw)
          await expect(undo).toHaveCount(0)
          expect(await gate.evaluate((s) => s.count)).toBe(2)
          expect(relay.codingAdvances).toBe(1)
          expect(relay.codingCancels).toBe(0)
          expect(fixture.observedCalls).toEqual([
            { call: 1, stage: 'read' },
            { call: 2, stage: 'proposal' },
          ])
        }
        await expect(card).toHaveCount(0)
        if (mode === 'complete') await refresh.click()
        await expect(runStatus).toContainText('No active run is reported')
        await expect(runs.locator('[aria-current="step"]')).toHaveCount(0)
        if (mode === 'complete') expect(relay.codingStatusReads).toBe(3)
        else {
          await runs.getByRole('button', { name: 'Stop following', exact: true }).click()
          await expect(runStatus).toContainText('Following stopped')
          // Allow a request already dispatched at Stop to reach the fixture, then
          // observe two full polling intervals with no further reads.
          await new Promise((resolve) => setTimeout(resolve, 200))
          const stoppedReads = relay.codingStatusReads
          await new Promise((resolve) => setTimeout(resolve, 2_100))
          expect(relay.codingStatusReads).toBe(stoppedReads)
          expect(relay.codingCancels).toBe(1)
          expect(relay.codingAdvances).toBe(0)
        }
        expect(fixture.observedCalls).toEqual(
          mode === 'complete'
            ? [
                { call: 1, stage: 'read' },
                { call: 2, stage: 'proposal' },
              ]
            : [{ call: 1, stage: 'read' }],
        )
        await expect(usage).toHaveCount(0)
        expect(relay.codingUsageSupport).toBe(1)
        expect(relay.codingAvailability).toBe(1)
        expect(relay.codingStarts).toBe(1)
        expect(relay.originalCalls).toBe(0)
        expect(relay.agentSendCalls).toBe(0)
        expect(await readFile(source, 'utf8')).toBe(raw)
      } finally {
        await app?.close().catch(() => {})
        await fixture?.close()
        await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
      }
    })
  }
}
