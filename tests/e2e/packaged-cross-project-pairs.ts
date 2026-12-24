import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { launchParallelCodingFixture } from './agent-server.ts'
import { CONNECTED } from './support.ts'

type Launch = (
  staged: string,
  fresh: string,
  home: string,
  profile: string,
) => Promise<ElectronApplication>

export function registerPackagedCrossProjectPairsSmoke(launch: Launch) {
  test('staged Windows Shared Runs admits two real project pairs and receives four isolated read-only proposals', async () => {
    const staged = process.env.BRASKIT_STAGED_WINDOWS
    test.skip(
      process.platform !== 'win32' || !staged,
      'The Windows staging job provides the package',
    )
    if (!staged) throw Error('Expected a staged Windows package')
    test.setTimeout(120_000)
    const fresh = await mkdtemp(join(tmpdir(), 'braskit-cross-project-pairs-'))
    const names = ['Synthetic Alpha Project', 'Synthetic Beta Project'] as const
    const paths = names.map((name) => join(fresh, name))
    const sourcePaths = paths.map((path) => join(path, 'source.txt'))
    const source = 'untouched\r\nsynthetic source'
    let app: ElectronApplication | undefined
    let fixture: Awaited<ReturnType<typeof launchParallelCodingFixture>> | undefined
    try {
      for (let i = 0; i < paths.length; i++) {
        await mkdir(paths[i]!)
        await writeFile(sourcePaths[i]!, source)
      }
      fixture = await launchParallelCodingFixture(join(fresh, 'source-fixture'), true)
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
      for (let i = 0; i < names.length; i++) {
        await app.evaluate(({ dialog }, selected) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
        }, paths[i]!)
        await projects.getByRole('button', { name: 'Add project…' }).first().click()
        await expect(
          projects.getByTestId('project-row').filter({ hasText: names[i]! }),
        ).toHaveAttribute('data-inspection', 'ok')
      }
      await tools.getByRole('button', { name: 'Runs', exact: true }).click()
      const runs = page.getByTestId('panel-runs')
      await expect(runs).toBeVisible()
      const composer = runs.getByRole('region', { name: 'Paired proposals across projects' })
      const overview = runs.getByRole('region', { name: 'Across-project coding status' })
      await expect(composer).toBeVisible()
      expect(relay.crossProjectCapacityReads).toBe(0)
      expect(fixture.observedCalls).toHaveLength(0)
      await composer.getByRole('button', { name: 'Check and open pair composer' }).click()
      await expect(
        composer.getByRole('status', { name: 'Cross-project configuration' }),
      ).toContainText('Two project pairs are configured')
      expect(relay.crossProjectCapacityReads).toBe(1)
      expect(fixture.observedCalls).toHaveLength(0)
      const picker = composer.getByRole('combobox', { name: 'Registered project' })
      const cards: Locator[] = []
      for (let i = 0; i < names.length; i++) {
        const value = await picker
          .getByRole('option', { name: new RegExp(names[i]! + '$') })
          .getAttribute('value')
        if (!value) throw Error('Missing registered synthetic project')
        await picker.selectOption(value)
        await composer.getByRole('button', { name: 'Prepare project pair' }).click()
        const card = composer.getByRole('region', { name: 'Pair ' + (i + 1) + ': ' + names[i]! })
        cards.push(card)
        await card
          .getByRole('textbox', { name: 'Literal text for both workers' })
          .fill(i === 0 ? '<alpha-literal>' : '<beta-literal>')
        const which = i === 0 ? 'Alpha' : 'Beta'
        await card
          .getByRole('textbox', { name: 'Instruction for A' })
          .fill('Synthetic ' + which + ' first task')
        await card
          .getByRole('textbox', { name: 'Instruction for B' })
          .fill('Synthetic ' + which + ' second task')
        for (const worker of ['A', 'B']) {
          await card
            .getByRole('checkbox', {
              name: new RegExp('I approve sending the displayed instruction for worker ' + worker),
            })
            .check()
        }
      }
      expect(fixture.observedCalls).toHaveLength(0)
      for (const card of cards)
        await card.getByRole('button', { name: 'Start both workers', exact: true }).click()
      const calls = () => fixture!.observedCalls.map((mark) => mark.slot + ':' + mark.stage).sort()
      await expect.poll(calls).toEqual(['a:read', 'b:read', 'c:read', 'd:read'])
      await overview.getByRole('button', { name: 'Check shown projects' }).click()
      for (const name of names) {
        const row = overview.getByRole('listitem').filter({ hasText: name })
        await expect(row.getByText('Worker A: Instruction request', { exact: true })).toBeVisible()
        await expect(row.getByText('Worker B: Instruction request', { exact: true })).toBeVisible()
      }
      expect(calls()).toEqual(['a:read', 'b:read', 'c:read', 'd:read'])
      // Release B before A, yet each Continue is explicit and stays in its project.
      for (const slot of ['d', 'c', 'b', 'a'] as const) fixture.release(slot, 'read')
      for (const card of cards) {
        for (const seat of ['A', 'B'])
          await card.getByRole('button', { name: 'Continue worker ' + seat, exact: true }).click()
      }
      await expect
        .poll(calls)
        .toEqual([
          'a:proposal',
          'a:read',
          'b:proposal',
          'b:read',
          'c:proposal',
          'c:read',
          'd:proposal',
          'd:read',
        ])
      for (const slot of ['b', 'd', 'a', 'c'] as const) fixture.release(slot, 'proposal')
      for (const [index, card] of cards.entries()) {
        await expect(
          card.getByText('Read-only proposal received. No file was changed.', { exact: true }),
        ).toHaveCount(2)
        const own = index === 0 ? ['a', 'b'] : ['c', 'd']
        const foreign = index === 0 ? ['c', 'd'] : ['a', 'b']
        for (const id of own)
          await expect(card.getByText('updated <' + id + '>', { exact: true })).toBeVisible()
        for (const id of foreign)
          await expect(card.getByText('updated <' + id + '>', { exact: true })).toHaveCount(0)
        await expect(card.getByRole('button', { name: /Apply/ })).toHaveCount(0)
      }
      expect(relay.parallelStarts).toBe(2)
      expect(relay.parallelAdvances).toBe(4)
      expect(relay.codingOverviewReads).toBe(1)
      expect(relay.codingStarts).toBe(0)
      expect(relay.agentSendCalls).toBe(0)
      expect(fixture.unexpectedSolo).toBe(0)
      for (const sourcePath of sourcePaths) expect(await readFile(sourcePath, 'utf8')).toBe(source)
      await composer.getByRole('button', { name: 'Close and discard all pairs' }).click()
      await expect(composer.getByRole('region', { name: /Pair [12]:/ })).toHaveCount(0)
      expect(calls()).toHaveLength(8)
    } finally {
      await app?.close().catch(() => {})
      try {
        await fixture?.close()
      } finally {
        await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
      }
    }
  })
}
