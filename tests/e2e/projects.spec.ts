import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchAgentFixture } from './agent-server.ts'
import { createRun } from './support.ts'

const ROW = '[data-testid="project-row"]'
const ROW_OK = `${ROW}[data-inspection="ok"]`

/** The text of the interface in the language the window shows, read from the shipped files. */
async function texts(page: Page): Promise<(key: string) => string> {
  const language = (await page.locator('html').getAttribute('lang')) === 'ru' ? 'ru' : 'en'
  const file = fileURLToPath(
    new URL(`../../packages/i18n/src/locales/${language}.json`, import.meta.url),
  )
  const strings: unknown = JSON.parse(await readFile(file, 'utf8'))
  return (key) => {
    const found = key
      .split('.')
      .reduce<unknown>(
        (node, part) =>
          typeof node === 'object' && node !== null
            ? (node as Record<string, unknown>)[part]
            : undefined,
        strings,
      )
    if (typeof found !== 'string') throw new Error(`There is no text for ${key}`)
    return found
  }
}

/** The folder dialog of the desktop app answers with this folder, as if it had been chosen. */
function chooseFolder(app: ElectronApplication, folder: string): Promise<void> {
  return app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] })
  }, folder)
}

test('a project is added, renamed and removed, and the list survives a restart', async () => {
  const run = createRun()
  await run.init()
  // On the same disk as the data folder of the app.
  const folder = await mkdtemp(join(tmpdir(), 'braskit-e2e-project-'))
  try {
    const name = basename(realpathSync.native(folder))
    const first = await run.launch()
    const text = await texts(first.page)
    const panel = first.page.getByTestId('panel-projects')
    await expect(panel).toBeVisible()
    await expect(panel.getByTestId('projects-empty')).toBeVisible()

    await chooseFolder(first.app, folder)
    await panel
      .getByRole('button', { name: text('panel.projects.add') })
      .first()
      .click()
    await expect(panel.locator(ROW_OK)).toHaveCount(1)
    await expect(panel.getByTestId('project-name')).toHaveText(name)
    await first.app.close()

    const second = await run.launch()
    const projects = second.page.getByTestId('panel-projects')
    await expect(projects.locator(ROW_OK)).toHaveCount(1)
    await expect(projects.getByTestId('project-name')).toHaveText(name)

    await projects.getByRole('button', { name: text('common.rename') }).click()
    await projects.getByRole('textbox', { name: text('panel.projects.nameLabel') }).fill('Site')
    await projects.getByRole('button', { name: text('common.save') }).click()
    await expect(projects.getByTestId('project-name')).toHaveText('Site')
    // The name changed before the server answered. Closing now could lose the command.
    await expect(projects.getByTestId('projects-list')).toHaveAttribute('aria-busy', 'false')
    await expect(projects.getByTestId('project-error')).toHaveCount(0)
    await second.app.close()

    const third = await run.launch()
    const renamed = third.page.getByTestId('panel-projects')
    await expect(renamed.locator(ROW_OK)).toHaveCount(1)
    await expect(renamed.getByTestId('project-name')).toHaveText('Site')

    await renamed.getByRole('button', { name: text('common.remove') }).click()
    // The question comes first: nothing has been removed yet.
    const dialog = third.page.getByRole('alertdialog')
    await expect(dialog).toBeVisible()
    await expect(renamed.locator(ROW)).toHaveCount(1)
    await dialog.getByRole('button', { name: text('common.remove') }).click()
    await expect(renamed.locator(ROW)).toHaveCount(0)
    await expect(renamed.getByTestId('projects-empty')).toBeVisible()
    // The row left before the server answered, as the name did above.
    await expect(renamed.getByTestId('projects-list')).toHaveAttribute('aria-busy', 'false')
    await third.app.close()

    const fourth = await run.launch()
    const empty = fourth.page.getByTestId('panel-projects')
    await expect(empty.getByTestId('projects-empty')).toBeVisible()
    await expect(empty.locator(ROW)).toHaveCount(0)
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
    await rm(folder, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('an inspected Git project can open the agent task composer', async () => {
  const run = createRun()
  const folder = await mkdtemp(join(tmpdir(), 'braskit-e2e-agent-'))
  try {
    await run.init()
    execFileSync('git', ['init', '--quiet', folder], { stdio: 'ignore' })
    const { app, page } = await run.launch()
    const text = await texts(page)
    const projects = page.getByTestId('panel-projects')
    await chooseFolder(app, folder)
    await projects
      .getByRole('button', { name: text('panel.projects.add') })
      .first()
      .click()
    await expect(projects.locator(ROW_OK)).toHaveCount(1)

    await page
      .getByTestId('panel-welcome')
      .getByRole('button', { name: text('panel.agent.open') })
      .click()
    const agent = page.getByTestId('panel-agent')
    await expect(agent).toBeVisible()
    await agent
      .getByRole('combobox', { name: text('panel.agent.project') })
      .selectOption({ index: 1 })
    const send = agent.getByRole('button', { name: text('panel.agent.send') })
    await expect(send).toBeDisabled()
    await agent
      .getByRole('textbox', { name: text('panel.agent.task') })
      .fill('Summarize the files in this project.')
    // The draft remains editable, but this app has no configured provider.
    await expect(send).toBeDisabled()
    const unconfigured = text('panel.settings.connections.state.notConfigured')
    await expect(agent.getByRole('status')).toContainText(unconfigured)
    await page
      .getByRole('navigation', { name: text('shell.navigation.label') })
      .getByRole('button', { name: text('panel.settings.title') })
      .click()
    const connections = page.getByTestId('panel-settings').getByRole('region', {
      name: text('panel.settings.connections.title'),
    })
    await expect(
      connections.getByRole('status', { name: text('panel.agent.provider') }),
    ).toHaveText(unconfigured)
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
    await rm(folder, { recursive: true, force: true, maxRetries: 10 })
  }
})

test('an inspected Git project can retry and retain an agent task without a provider account', async () => {
  const run = createRun()
  const folder = await mkdtemp(join(tmpdir(), 'braskit-e2e-agent-'))
  let fixture: Awaited<ReturnType<typeof launchAgentFixture>> | undefined
  let app: ElectronApplication | undefined
  const firstPrompt = 'Review this small example.'
  const unsentDraft = 'This is a new draft, not the failed task.'
  const provisional = 'Deterministic reply'
  const answer = provisional + ' from the desktop test.'

  async function panel(page: Page, restoredLayout = false) {
    const text = await texts(page)
    const agent = page.getByTestId('panel-agent')
    const tools = page.getByRole('navigation', { name: text('shell.navigation.label') })
    const agentTab = page
      .locator('.dv-tab')
      .filter({ has: page.getByText(text('panel.agent.title'), { exact: true }) })
    if (restoredLayout) {
      // The toolbar appears only after the saved layout has settled.
      await expect(tools).toBeVisible()
      await expect(agentTab).toHaveCount(1)
    }
    const review = tools.getByRole('button', { name: text('shell.navigation.review'), exact: true })
    await review.click()
    await expect(agent).toBeVisible()
    await expect(agentTab).toHaveCount(1)
    await agent
      .getByRole('combobox', { name: text('panel.agent.project') })
      .selectOption({ index: 1 })
    return {
      agent,
      text,
      transcript: agent.getByRole('log', { name: text('panel.agent.transcript') }),
      status: agent.getByRole('status'),
      session: agent.getByRole('combobox', { name: text('panel.agent.session') }),
    }
  }

  try {
    await run.init()
    execFileSync('git', ['init', '--quiet', folder], { stdio: 'ignore' })
    console.info('Agent E2E: starting loopback fixture')
    fixture = await launchAgentFixture(run.home)
    console.info('Agent E2E: opening desktop')
    const first = await run.launch()
    app = first.app
    const text = await texts(first.page)
    const projects = first.page.getByTestId('panel-projects')
    await chooseFolder(app, folder)
    await projects
      .getByRole('button', { name: text('panel.projects.add') })
      .first()
      .click()
    await expect(projects.locator(ROW_OK)).toHaveCount(1)

    console.info('Agent E2E: opening inspected project in Agent panel')
    const { agent, transcript, status } = await panel(first.page)
    const input = agent.getByRole('textbox', { name: text('panel.agent.task') })
    const send = agent.getByRole('button', { name: text('panel.agent.send') })
    await input.fill(firstPrompt)
    await send.click()
    await expect(status.getByText(text('panel.agent.state.running'), { exact: true })).toBeVisible()
    await expect(transcript.getByText(firstPrompt, { exact: true })).toBeVisible()
    await expect(send).toBeDisabled()
    const preview = transcript.getByTestId('agent-live-preview')
    // The provider is still gated. Seeing text here proves it was not the final reply.
    await expect(preview.getByText(provisional, { exact: true })).toBeVisible()
    await expect(transcript.getByText(answer, { exact: true })).toHaveCount(0)
    console.info('Agent E2E: delivering synthetic failure')
    fixture.release('fail')
    const failure = transcript.getByRole('alert')
    await expect(failure).toHaveText(
      text('panel.agent.outcome.failed') + ': ' + text('panel.agent.retry'),
    )
    await expect(transcript).not.toContainText('fixture-internal-error-marker')
    await expect(preview).toHaveCount(0)
    await expect(transcript.getByText(provisional, { exact: true })).toHaveCount(0)

    const originalTurn = await transcript
      .locator('[data-turn-id]')
      .filter({ hasText: firstPrompt })
      .getAttribute('data-turn-id')
    if (!originalTurn) throw new Error('The original message had no turn ID')
    const attempt = transcript.locator('[data-retry-of]')
    const retry = transcript.getByRole('button', { name: text('panel.agent.retryAction') })
    await expect(attempt).toHaveCount(0)
    await expect(status.getByText(text('panel.agent.state.idle'), { exact: true })).toBeVisible()
    await input.fill(unsentDraft)
    await expect(retry).toBeEnabled()
    await retry.click()
    await expect(status.getByText(text('panel.agent.state.running'), { exact: true })).toBeVisible()
    await expect(retry).toBeDisabled()
    await expect(send).toBeDisabled()
    await expect(attempt).toHaveAttribute('data-retry-of', originalTurn)
    await expect(attempt).toHaveAttribute('data-turn-id', /.+/)
    const attemptTurn = await attempt.getAttribute('data-turn-id')
    expect(attemptTurn).not.toBe(originalTurn)
    await expect(attempt.getByText(firstPrompt, { exact: true })).toBeVisible()
    await expect(attempt.getByText(text('panel.agent.retryAttempt'), { exact: true })).toBeVisible()
    await expect(input).toHaveValue(unsentDraft)
    await expect(preview.getByText(provisional, { exact: true })).toBeVisible()
    await expect(transcript.getByText(answer, { exact: true })).toHaveCount(0)
    console.info('Agent E2E: delivering synthetic success')
    fixture.release('complete')
    await expect(transcript.getByText(answer, { exact: true })).toBeVisible()
    await expect(preview).toHaveCount(0)
    await expect(transcript.getByText(text('panel.agent.outcome.success'))).toBeVisible()
    await expect(transcript.getByRole('alert')).toHaveCount(1)

    console.info('Agent E2E: closing the desktop')
    await app.close()
    app = undefined
    console.info('Agent E2E: stopping loopback fixture')
    await fixture.close()
    fixture = undefined

    // Restart both processes; reconnecting only the UI would not prove transcript persistence.
    fixture = await launchAgentFixture(run.home)
    console.info('Agent E2E: reopening desktop')
    const second = await run.launch()
    app = second.app
    console.info('Agent E2E: reopening retained Agent session')
    const restored = await panel(second.page, true)
    await restored.session.selectOption({ label: firstPrompt })
    await expect(restored.transcript.getByText(firstPrompt, { exact: true })).toHaveCount(2)
    await expect(restored.transcript.getByText(answer, { exact: true })).toBeVisible()
    await expect(restored.transcript.getByTestId('agent-live-preview')).toHaveCount(0)
    await expect(restored.transcript.getByText(provisional, { exact: true })).toHaveCount(0)
    await expect(restored.transcript.locator('[data-retry-of]')).toHaveAttribute(
      'data-retry-of',
      originalTurn,
    )
    await expect(restored.transcript.locator('[data-retry-of]')).toHaveAttribute(
      'data-turn-id',
      attemptTurn ?? '',
    )
    await expect(
      restored.transcript.getByRole('button', { name: restored.text('panel.agent.retryAction') }),
    ).toHaveCount(0)
    await expect(restored.transcript.getByRole('alert')).toHaveText(
      restored.text('panel.agent.outcome.failed') + ': ' + restored.text('panel.agent.retry'),
    )
    await expect(
      restored.transcript.getByText(restored.text('panel.agent.outcome.success')),
    ).toBeVisible()
    expect(run.errors).toEqual([])
  } finally {
    try {
      await app?.close()
    } finally {
      try {
        await fixture?.close()
      } finally {
        await run.dispose()
        await rm(folder, { recursive: true, force: true, maxRetries: 10 })
      }
    }
  }
})
