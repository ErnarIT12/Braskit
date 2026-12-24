import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { launchAgentFixture } from './agent-server.ts'
import { registerPackagedCrossProjectPairsSmoke } from './packaged-cross-project-pairs.ts'
import { registerPackagedParallelCodingSmoke } from './packaged-parallel-draft-coding.ts'
import { registerPackagedDraftCodingSmoke } from './packaged-draft-coding.ts'
import { registerPackagedFileCatalogSmoke } from './packaged-file-catalog.ts'
import { exercisePackagedReplyReplacement } from './packaged-reply-replacement.ts'
import { CONNECTED } from './support.ts'

type LaunchPackaged = (
  staged: string,
  fresh: string,
  home: string,
  profile: string,
) => Promise<ElectronApplication>

export function registerPackagedReviewBatchSmoke(launch: LaunchPackaged) {
  registerPackagedFileCatalogSmoke(launch)
  registerPackagedDraftCodingSmoke(launch)
  registerPackagedParallelCodingSmoke(launch)
  registerPackagedCrossProjectPairsSmoke(launch)
  test('staged Windows runs a fixture review pair once after reconnect', async () => {
    const staged = process.env.BRASKIT_STAGED_WINDOWS
    test.skip(
      process.platform !== 'win32' || !staged,
      'The Windows staging job provides the package',
    )
    if (!staged) throw Error('Expected a staged Windows package')
    test.setTimeout(120_000)
    const fresh = await mkdtemp(join(tmpdir(), 'braskit-packaged-review-pair-'))
    const alpha = 'Alpha Review'
    const beta = 'Beta Review'
    const prompts = [
      'First distinct synthetic review text',
      'Second distinct synthetic review text',
    ] as const
    const answer = 'Deterministic reply from the desktop test.'
    let app: ElectronApplication | undefined
    let fixture: Awaited<ReturnType<typeof launchAgentFixture>> | undefined
    try {
      fixture = await launchAgentFixture(join(fresh, 'source-fixture'), 'parallel')
      app = await launch(staged, fresh, join(fresh, 'packaged-home'), join(fresh, 'profile'))
      expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
      const page = await app.firstWindow()
      await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
      await expect(page).toHaveURL('braskit://app/index.html')

      // Observe only the synthetic packaged process's exact WS URL, never its handshake
      // or state file. Route just this page and URL to the separate source fixture.
      const ownSocket = page.waitForEvent('websocket', {
        predicate: (socket) => /^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(socket.url()),
      })
      await page.reload()
      const relay = await fixture.routeParallel(page, (await ownSocket).url())
      await page.reload()
      await expect(page.locator(CONNECTED)).toBeVisible()
      await expect.poll(() => relay.welcomes).toBe(1)
      const tools = page.getByRole('navigation', { name: 'Workbench tools' })
      await tools.getByRole('button', { name: 'Projects' }).click()
      const projects = page.getByTestId('panel-projects')
      for (const name of [alpha, beta]) {
        const folder = join(fresh, name)
        await mkdir(folder)
        await app.evaluate(({ dialog }, selected) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
        }, folder)
        await projects.getByRole('button', { name: 'Add project…' }).first().click()
        const row = projects.getByTestId('project-row').filter({ hasText: name })
        await expect(row).toHaveAttribute('data-inspection', 'ok')
      }

      await tools.getByRole('button', { name: 'Review chat' }).click()
      const agent = page.getByTestId('panel-agent')
      const project = agent.getByRole('combobox', { name: 'Choose a project' })
      async function pick(name: string) {
        const value = await project
          .getByRole('option', { name: new RegExp('^' + name) })
          .getAttribute('value')
        if (!value) throw Error('Expected the synthetic project selection')
        await project.selectOption(value)
      }
      await pick(alpha)
      await agent.getByRole('button', { name: 'Review activity' }).click()
      const group = agent.getByRole('region', { name: 'Parallel text review' })
      const toggle = group.getByRole('button', { name: 'Parallel text review' })
      await toggle.click()
      const send = group.getByRole('button', { name: 'Send two text reviews' })
      for (const index of [0, 1] as const) {
        const text = group.getByRole('textbox', { name: `Review ${index + 1}` })
        await text.fill(prompts[index])
        await expect(text).toHaveValue(prompts[index])
      }
      await expect(send).toBeDisabled()
      expect(fixture.observedCalls).toEqual([])
      expect(relay.originalCalls).toBe(0)
      const consent = group.getByRole('checkbox')
      await consent.check()
      await expect(consent).toBeChecked()
      await expect(send).toBeEnabled()
      const sourceTab = page.locator('.dv-tab').filter({ hasText: /^Agent$/ })
      const pause = page.getByRole('checkbox', {
        name: 'Pause new Review submissions in this window',
      })
      await tools.getByRole('button', { name: 'Settings' }).click()
      await pause.check()
      await sourceTab.click()
      await expect(send).toBeDisabled()
      await expect(consent).toBeChecked()
      for (const index of [0, 1] as const) {
        await expect(group.getByRole('textbox', { name: `Review ${index + 1}` })).toHaveValue(
          prompts[index],
        )
      }
      expect(relay.originalCalls).toBe(0)
      expect(fixture.observedCalls).toEqual([])
      await tools.getByRole('button', { name: 'Settings' }).click()
      await pause.uncheck()
      await sourceTab.click()
      await expect(send).toBeEnabled()
      expect(relay.originalCalls).toBe(0)
      expect(fixture.observedCalls).toEqual([])
      await send.click()

      await expect.poll(() => relay.lostReplies).toBe(1)
      await expect.poll(() => relay.welcomes).toBeGreaterThanOrEqual(2)
      await expect(page.locator(CONNECTED)).toBeVisible()
      await expect
        .poll(() => fixture!.observedCalls)
        .toEqual([
          { call: 1, pending: 1 },
          { call: 2, pending: 2 },
        ])
      await expect(group.getByText('Running', { exact: true })).toHaveCount(2)
      expect(relay.duplicateAccepted).toBe(1)
      expect(relay.originalCalls).toBe(1)

      fixture.releaseParallel(1, 'complete')
      fixture.releaseParallel(2, 'fail')
      const success = group.getByRole('listitem').filter({
        has: page.getByText('Completed', { exact: true }),
      })
      const failure = group.getByRole('listitem').filter({
        has: page.getByText('Failed', { exact: true }),
      })
      await expect(success).toBeVisible()
      await expect(failure).toBeVisible()
      const history = agent.getByRole('region', { name: 'Recent paired reviews' })
      expect(relay.historyReads).toBe(0)
      await expect(history).toHaveCount(1)
      await expect(history.getByRole('button', { name: 'Load recent pairs' })).toHaveCount(1)
      await history.getByRole('button', { name: 'Load recent pairs' }).click()
      await expect(history.getByText('Completed', { exact: true })).toBeVisible()
      await expect(history.getByText('Failed', { exact: true })).toBeVisible()
      await expect(history.getByText(alpha, { exact: true })).toBeVisible()
      expect(relay.historyReads).toBe(1)
      expect(relay.originalCalls).toBe(1)
      expect(fixture.observedCalls).toHaveLength(2)
      const successLink = success.getByRole('button', { name: /Open Review [12] transcript/ })
      const number = (await successLink.textContent())?.match(/[12]/)?.[0]
      if (number !== '1' && number !== '2') throw Error('Expected a numbered Review transcript')
      const successfulText = number === '1' ? prompts[0] : prompts[1]
      const failedText = number === '1' ? prompts[1] : prompts[0]
      await successLink.click()
      const transcript = agent.getByRole('log')
      await expect(transcript.getByText(successfulText, { exact: true })).toBeVisible()
      await expect(transcript.getByText(answer, { exact: true })).toBeVisible()
      const successfulSessionId = await agent
        .getByRole('combobox', { name: 'Session', exact: true })
        .inputValue()
      expect(successfulSessionId).not.toBe('')

      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
      await failure.getByRole('button', { name: /Open Review [12] transcript/ }).click()
      await expect(transcript.getByText(failedText, { exact: true })).toBeVisible()
      await expect(transcript.getByText(answer, { exact: true })).toHaveCount(0)
      await expect(transcript.getByRole('alert')).toContainText('Turn failed')

      // This is the packaged renderer reading real retained measurements from the
      // source-only fixture server, not an intercepted or manufactured RPC result.
      const activity = agent.getByRole('region', { name: 'Review activity', exact: true })
      const showProjectTokens = activity.getByRole('button', {
        name: 'Show recent project tokens',
        exact: true,
      })
      const alphaTokens = activity.getByText(
        'Measured sessions: 1 · 3 input tokens · 4 output tokens',
        {
          exact: true,
        },
      )
      const noMeasurements = activity.getByText('No recent project measurements available.', {
        exact: true,
      })
      await expect(showProjectTokens).toBeVisible()
      await expect(alphaTokens).toHaveCount(0)
      await expect(noMeasurements).toHaveCount(0)
      expect(relay.projectUsageReads).toBe(0)
      await showProjectTokens.click()
      await expect(alphaTokens).toBeVisible()
      expect(relay.projectUsageReads).toBe(1)

      await pick(beta)
      await expect(showProjectTokens).toBeVisible()
      await expect(alphaTokens).toHaveCount(0)
      await expect(noMeasurements).toHaveCount(0)
      expect(relay.projectUsageReads).toBe(1)
      await showProjectTokens.click()
      await expect(noMeasurements).toBeVisible()
      await expect(alphaTokens).toHaveCount(0)
      expect(relay.projectUsageReads).toBe(2)
      await expect(history.getByText('Completed', { exact: true })).toHaveCount(0)
      expect(relay.historyReads).toBe(1)
      await expect(history).toHaveCount(1)
      await expect(history.getByRole('button', { name: 'Load recent pairs' })).toHaveCount(1)
      await history.getByRole('button', { name: 'Load recent pairs' }).click()
      await expect(history.getByText('No accepted review pairs for this project.')).toBeVisible()
      expect(relay.historyReads).toBe(2)
      // Return to a real, previously recorded project without fetching its pair history
      // or opening a transcript. Inspect changes only the shared panel's selected project.
      await agent.getByRole('button', { name: 'Across projects', exact: true }).click()
      const inspect = agent.getByRole('button', { name: 'Inspect reviews: ' + alpha, exact: true })
      await inspect.press('Enter')
      await expect(project.locator('option:checked')).toContainText(alpha)
      await expect(agent.getByRole('button', { name: 'Review activity' })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
      await expect(agent.getByRole('combobox', { name: 'Session', exact: true })).toHaveValue('')
      await expect(transcript).toHaveCount(0)
      await expect(history.getByRole('button', { name: 'Load recent pairs' })).toBeVisible()
      expect(relay.historyReads).toBe(2)
      await expect(showProjectTokens).toBeVisible()
      await expect(alphaTokens).toHaveCount(0)
      await expect(noMeasurements).toHaveCount(0)
      expect(relay.projectUsageReads).toBe(2)
      expect(relay.originalCalls).toBe(1)
      expect(fixture.observedCalls).toHaveLength(2)
      const baselineSendCalls = relay.agentSendCalls
      await exercisePackagedReplyReplacement({
        app,
        page,
        folder: fresh,
        projectName: alpha,
        sessionId: successfulSessionId,
        answer,
        renameCalls: () => relay.reviewRenames,
        noNewSends() {
          expect(relay.agentSendCalls).toBe(baselineSendCalls)
          expect(relay.originalCalls).toBe(1)
          expect(fixture!.observedCalls).toHaveLength(2)
        },
      })
      await pick(beta)
      const reviewActivity = agent.getByRole('button', { name: 'Review activity', exact: true })
      if ((await reviewActivity.getAttribute('aria-expanded')) !== 'true')
        await reviewActivity.click()
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
      const betaDraft = group.getByRole('textbox', { name: 'Review 1' })
      await expect(betaDraft).toHaveValue('')
      await expect(group.getByText('Completed', { exact: true })).toHaveCount(0)
      await betaDraft.fill('Unsent Beta-only draft')
      await group.getByRole('checkbox').check()
      await toggle.focus()
      const popoutResult = app.waitForEvent('window')
      await page.keyboard.press('Control+K')
      await page
        .locator('[data-testid="palette"] [cmdk-item][data-value="workbench.popoutGroup"]')
        .click()
      const popout = await popoutResult
      const moved = popout.getByRole('region', { name: 'Parallel text review' })
      await expect(moved.getByRole('button', { name: 'Parallel text review' })).toBeDisabled()
      await expect(moved.getByRole('textbox')).toHaveCount(0)
      await expect(
        moved.getByText('Open parallel text review in the main workbench window.'),
      ).toBeVisible()
      expect(relay.originalCalls).toBe(1)
      expect(relay.historyReads).toBe(2)
      expect(fixture.observedCalls).toHaveLength(2)
      await expect(
        popout.getByRole('button', { name: 'Show recent project tokens', exact: true }),
      ).toHaveCount(0)
      expect(relay.projectUsageReads).toBe(2)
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
}
