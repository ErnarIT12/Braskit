import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'

/** Reuses the existing built, nonpackaged Linux Electron fixture, not a native package/sandbox gate. */
export async function exerciseLinuxWorkspaceFoundation(
  app: ElectronApplication,
  page: Page,
  root: string,
) {
  expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(false)
  await expect(page).toHaveURL('braskit://app/index.html')
  expect(
    await page.evaluate(() => {
      const bridge = Reflect.get(globalThis, 'braskit') as unknown
      return (
        typeof bridge === 'object' &&
        bridge !== null &&
        'platform' in bridge &&
        bridge.platform === 'linux' &&
        'dialog' in bridge &&
        !('github' in bridge)
      )
    }),
  ).toBe(true)
  const names = ['catalog-linux-a.txt', 'catalog-linux-b.txt'] as const
  const paths = [join(root, names[0]), join(root, names[1])] as const
  const contents = [
    '<linux-secret-a>\nA only',
    '<linux-secret-b>\r\nB only 😀 ' + 'x'.repeat(2000),
  ] as const
  await Promise.all([writeFile(paths[0], contents[0]), writeFile(paths[1], contents[1])])

  // Count only native File operations and method names on the already-connected fixture's
  // own loopback socket. Preserve every native operation; retain no file bytes or message data.
  const probe = await page.evaluateHandle(([a, b]) => {
    type NamedFile = { name: string }
    type Socket = { url: string }
    const browser = globalThis as unknown as {
      File: { prototype: { slice(this: NamedFile, ...args: unknown[]): unknown } }
      FileReader: { prototype: { readAsArrayBuffer(this: unknown, blob: unknown): void } }
      WebSocket: { prototype: { send(this: Socket, data: unknown): void } }
    }
    const counts = {
      a: 0,
      b: 0,
      reads: 0,
      status: 0,
      overview: 0,
      usage: 0,
      setup: 0,
      parallelSetup: 0,
      batchSetup: 0,
      forbidden: 0,
    }
    const slice = browser.File.prototype.slice
    const read = browser.FileReader.prototype.readAsArrayBuffer
    const send = browser.WebSocket.prototype.send
    const forbidden = new Set([
      'agent.session.create',
      'agent.message.send',
      'agent.turn.retry',
      'agent.queue.resume',
      'agent.reviewBatch.start',
      'draftCoding.start',
      'draftCoding.advance',
      'draftCoding.parallelStart',
      'draftCoding.parallelAdvance',
    ])
    browser.File.prototype.slice = function (this: NamedFile, ...args: unknown[]) {
      if (this.name === a) counts.a++
      else if (this.name === b) counts.b++
      return slice.apply(this, args)
    }
    browser.FileReader.prototype.readAsArrayBuffer = function (this: unknown, blob: unknown) {
      counts.reads++
      read.call(this, blob)
    }
    browser.WebSocket.prototype.send = function (this: Socket, data: unknown) {
      if (/^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(this.url) && typeof data === 'string') {
        try {
          const call = JSON.parse(data) as { type?: unknown; method?: unknown } | null
          if (call?.type === 'call') {
            if (call.method === 'draftCoding.status') counts.status++
            else if (call.method === 'draftCoding.projectOverview') counts.overview++
            else if (call.method === 'agent.reviewUsage.project') counts.usage++
            else if (call.method === 'draftCoding.availability') counts.setup++
            else if (call.method === 'draftCoding.parallelAvailability') counts.parallelSetup++
            else if (call.method === 'agent.reviewBatch.available') counts.batchSetup++
            else if (typeof call.method === 'string' && forbidden.has(call.method))
              counts.forbidden++
          }
        } catch {
          // No test diagnostics or retained contents; pass the original frame through.
        }
      }
      send.call(this, data)
    }
    return {
      counts,
      restore() {
        browser.File.prototype.slice = slice
        browser.FileReader.prototype.readAsArrayBuffer = read
        browser.WebSocket.prototype.send = send
      },
    }
  }, names)
  const observed = () => probe.evaluate((state) => state.counts)
  const tools = page.getByRole('navigation', { name: 'Workbench tools' })
  const picker = page.getByRole('combobox', { name: 'Workbench project' })
  const local = page.getByTestId('panel-local-file')
  const catalog = local.getByRole('region', { name: 'Selected files', exact: true })
  const draft = local.getByRole('textbox', { name: 'Local draft', exact: true })
  const row = (index: 0 | 1) =>
    catalog.getByRole('button', {
      name: 'Open selected ' + (index + 1) + '. ' + names[index],
      exact: true,
    })
  async function openLocal(project: string) {
    await expect(picker.locator('option:checked')).toHaveText(project)
    await tools.getByRole('button', { name: 'Local file', exact: true }).click()
    await expect(local).toBeVisible()
  }
  async function empty() {
    await expect(draft).toHaveCount(0)
    await expect(local.getByTestId('local-file-name')).toHaveCount(0)
    await expect(catalog.getByRole('button', { name: /^Open selected / })).toHaveCount(0)
  }
  try {
    await openLocal('main')
    await empty()
    await local.getByRole('button', { name: 'New text draft', exact: true }).click()
    await expect(
      local.getByText('New text draft · not a file on disk', { exact: true }),
    ).toBeVisible()
    await expect(draft).toHaveValue('')
    await local.getByRole('button', { name: 'Compare with empty draft', exact: true }).click()
    await expect(local.getByText('The new draft is empty.', { exact: true })).toBeVisible()
    await draft.fill('local unsaved text')
    await local.getByRole('button', { name: 'Clear draft text', exact: true }).click()
    await expect(draft).toHaveValue('')
    await local.getByRole('button', { name: 'Close draft', exact: true }).click()
    await empty()
    const chooser = page.waitForEvent('filechooser')
    await local.getByLabel('Browse selected files', { exact: true }).click()
    await (await chooser).setFiles([...paths])
    await expect(row(0)).toBeEnabled()
    await expect(row(1)).toBeEnabled()
    await expect(draft).toHaveCount(0)
    await expect(local).not.toContainText('linux-secret-a')
    await expect(local).not.toContainText('linux-secret-b')
    expect(await observed()).toEqual({
      a: 0,
      b: 0,
      reads: 0,
      status: 0,
      overview: 0,
      usage: 0,
      setup: 0,
      parallelSetup: 0,
      batchSetup: 0,
      forbidden: 0,
    })

    await row(1).click()
    await expect(local.getByTestId('local-file-name')).toHaveText(names[1])
    await expect(draft).toHaveValue(contents[1].replace(/\r\n/g, '\n'))
    await expect(row(0)).toBeEnabled()
    await expect(row(1)).toHaveCount(0)
    expect(await observed()).toEqual({
      a: 0,
      b: 1,
      reads: 1,
      status: 0,
      overview: 0,
      usage: 0,
      setup: 0,
      parallelSetup: 0,
      batchSetup: 0,
      forbidden: 0,
    })

    const wrap = local.getByRole('checkbox', { name: 'Wrap long lines', exact: true })
    const horizontal = () =>
      draft.evaluate((node) => {
        const el = node as unknown as { scrollWidth: number; clientWidth: number }
        return el.scrollWidth > el.clientWidth + 1
      })
    await expect(wrap).toBeChecked()
    await expect(draft).toHaveAttribute('wrap', 'soft')
    await expect.poll(horizontal).toBe(false)
    await wrap.uncheck()
    await expect(draft).toHaveAttribute('wrap', 'off')
    await expect.poll(horizontal).toBe(true)
    await expect(draft).toHaveValue(contents[1].replace(/\r\n/g, '\n'))
    await wrap.check()
    await expect(draft).toHaveAttribute('wrap', 'soft')
    await expect.poll(horizontal).toBe(false)

    await draft.fill('edited only in this local draft')
    await expect(draft).toHaveValue('edited only in this local draft')
    await expect(row(0)).toBeEnabled()
    await tools.getByRole('button', { name: 'Runs', exact: true }).click()
    const switchRuns = page.getByTestId('panel-runs')
    await switchRuns
      .getByRole('combobox', { name: 'Run view' })
      .selectOption({ label: 'Across projects' })
    const across = switchRuns.getByRole('region', { name: 'Across-project coding status' })
    await expect(across.getByText('Current workbench', { exact: true })).toBeVisible()
    await across.getByRole('button', { name: /^Switch workbench: \d+\. unrelated$/ }).click()
    const warning = page.getByRole('alertdialog', { name: 'Switch workbench?' })
    await expect(warning).toBeVisible()
    await warning.getByRole('button', { name: 'Discard and switch', exact: true }).click()
    await expect(warning).toHaveCount(0)
    await expect(
      page
        .getByRole('region', { name: 'Project workspace' })
        .getByRole('heading', { name: 'unrelated', level: 1, exact: true }),
    ).toBeVisible()
    await openLocal('unrelated')
    await empty()
    await picker.selectOption({ label: 'main' })
    await tools.getByRole('button', { name: 'Home', exact: true }).click()
    const home = page.getByTestId('panel-welcome')
    await expect(home.getByRole('heading', { level: 1, name: 'main', exact: true })).toBeVisible()
    await expect(home.getByRole('button', { name: 'Open GitHub tasks', exact: true })).toHaveCount(
      0,
    )
    await openLocal('main')
    await empty()

    // The ordinary dev fixture explicitly disables provider setup. The local status read must
    // say unavailable, not invent an active or idle agent, and the setup check must stay local.
    await tools.getByRole('button', { name: 'Runs', exact: true }).click()
    const runs = page.getByTestId('panel-runs')
    await expect(runs).toBeVisible()
    const runStatus = runs.getByRole('status', { name: 'Draft Coding run status' })
    await expect(runStatus).toHaveText('Run status has not been checked.')
    await runs.getByRole('button', { name: 'Refresh run status' }).click()
    await expect(runStatus).toHaveText('Run status is unavailable.')
    await tools.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByTestId('panel-settings')
    await expect(settings).toBeVisible()
    const setup = settings.getByRole('status', { name: 'Draft Coding (API)' })
    await expect(setup).toHaveText('Configuration not checked')
    await settings.getByRole('button', { name: 'Check AI modes' }).click()
    await expect(setup).toHaveText('Not configured on this server')
    await expect(
      settings.getByRole('status', { name: 'Compare two coding proposals (API)' }),
    ).toHaveText('Not configured on this server')
    await expect(settings.getByRole('status', { name: 'Parallel text Review' })).toHaveText(
      'Parallel Review support is unavailable or uncertain.',
    )
    const usage = settings.getByRole('region', { name: 'Usage & app limits' })
    await expect(usage.getByText('100,000 UTF-16 units', { exact: true })).toBeVisible()
    await expect(usage.getByText('8,000 UTF-16 units', { exact: true })).toBeVisible()
    await usage.getByRole('button', { name: 'Open Review chat', exact: true }).click()
    const review = page.getByTestId('panel-agent')
    await expect(review).toBeVisible()
    const activity = review.getByRole('button', { name: 'Review activity', exact: true })
    if ((await activity.getAttribute('aria-expanded')) !== 'true') await activity.click()
    const measured = review.getByRole('button', { name: 'Show recent project tokens', exact: true })
    await expect(measured).toBeVisible()
    expect((await observed()).usage).toBe(0)
    await measured.click()
    await expect(
      review.getByText('No recent project measurements available.', { exact: true }),
    ).toBeVisible()
    expect(await observed()).toEqual({
      a: 0,
      b: 1,
      reads: 1,
      status: 1,
      overview: 0,
      usage: 1,
      setup: 1,
      parallelSetup: 1,
      batchSetup: 1,
      forbidden: 0,
    })
    expect(await readFile(paths[0])).toEqual(Buffer.from(contents[0]))
    expect(await readFile(paths[1])).toEqual(Buffer.from(contents[1]))
  } finally {
    await probe.evaluate((state) => state.restore()).catch(() => {})
    await probe.dispose().catch(() => {})
  }
}
