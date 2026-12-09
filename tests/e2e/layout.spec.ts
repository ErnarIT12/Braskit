import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createRun } from './support.ts'

/** The group that holds the panel; its single tab is how a test grabs it. */
const groupOf = (page: Page, panel: 'welcome' | 'server'): Locator =>
  page.locator('.dv-groupview').filter({ has: page.getByTestId(`panel-${panel}`) })

/**
 * Where the first panel is relative to the second. A panel that is not on screen yet, as while the
 * layout is rebuilt, is "nowhere": the answer is false and a poll asks again, nothing throws.
 */
async function isRightOf(panel: Locator, other: Locator): Promise<boolean> {
  const [box, otherBox] = await Promise.all([panel.boundingBox(), other.boundingBox()])
  return box !== null && otherBox !== null && box.x > otherBox.x
}
async function isBelow(panel: Locator, other: Locator): Promise<boolean> {
  const [box, otherBox] = await Promise.all([panel.boundingBox(), other.boundingBox()])
  return box !== null && otherBox !== null && box.y > otherBox.y
}

/** Both panels are shown: the connection opens before the layout has been built. */
async function panelsShown(page: Page): Promise<{ welcome: Locator; server: Locator }> {
  const welcome = page.getByTestId('panel-welcome')
  const server = page.getByTestId('panel-server')
  await expect(welcome).toBeVisible()
  await expect(server).toBeVisible()
  return { welcome, server }
}

/** Runs a command from the palette. Items carry the id of their command, whatever the language. */
async function runCommand(page: Page, id: string): Promise<void> {
  await page.keyboard.press('Control+K')
  await page.locator(`[data-testid="palette"] [cmdk-item][data-value="${id}"]`).click()
}

async function popoutContentSize(app: ElectronApplication) {
  const size = await app.evaluate(({ BrowserWindow }) => {
    const popout = BrowserWindow.getAllWindows().find((window) => window.getParentWindow())
    const [width = 0, height = 0] = popout?.getContentSize() ?? []
    return popout ? { width, height } : null
  })
  if (!size) throw new Error('There is no popout window')
  return size
}

test('a rearranged layout comes back after a restart, and a reset undoes it', async () => {
  const run = createRun()
  await run.init()
  try {
    const first = await run.launch()
    const { welcome, server } = await panelsShown(first.page)
    // The default layout puts the server panel below the welcome panel.
    await expect.poll(() => isBelow(server, welcome)).toBe(true)
    let before = ''
    await expect
      .poll(async () => (before = (await run.layoutText()) ?? ''), { timeout: 10_000 })
      .not.toBe('')

    const group = groupOf(first.page, 'welcome')
    const box = await group.boundingBox()
    if (!box) throw new Error('The welcome group is not on screen')
    const { width, height } = box
    // Intermediate steps let the HTML5 drag and drop see dragover on the drop zone.
    await groupOf(first.page, 'server')
      .locator('.dv-tab')
      .dragTo(group, { targetPosition: { x: 0.9 * width, y: 0.5 * height }, steps: 10 })
    await expect.poll(() => isRightOf(server, welcome)).toBe(true)
    await expect.poll(() => run.layoutText(), { timeout: 10_000 }).not.toBe(before)
    await first.app.close()

    const second = await run.launch()
    const { welcome: welcomeAgain, server: serverAgain } = await panelsShown(second.page)
    await expect.poll(() => isRightOf(serverAgain, welcomeAgain)).toBe(true)

    await runCommand(second.page, 'workbench.resetLayout')
    // The panels are unmounted for a moment while the layout is rebuilt.
    await expect.poll(() => isBelow(serverAgain, welcomeAgain)).toBe(true)
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
  }
})

test('a damaged layout file is kept aside and the default layout opens', async () => {
  const run = createRun()
  await run.init()
  try {
    await mkdir(run.clientState, { recursive: true })
    await writeFile(run.layoutFile, '{"version":1,"workspaceId":"main","dockview":{"grid"')
    const { page } = await run.launch()

    await expect(
      page.locator('[data-testid="notice"][data-kind="layout_restore_failed"]'),
    ).toBeVisible()
    const { welcome, server } = await panelsShown(page)
    await expect.poll(() => isBelow(server, welcome)).toBe(true)
    const aside = (await readdir(run.clientState)).filter((name) =>
      /^layout\.main\.corrupt-\d+\.json$/.test(name),
    )
    expect(aside).toHaveLength(1)
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
  }
})

test('a popped out group reopens with the same size after a restart and returns when closed', async () => {
  const run = createRun()
  await run.init()
  try {
    const first = await run.launch()
    await groupOf(first.page, 'server').locator('.dv-tab').click()
    const [popout] = await Promise.all([
      first.app.waitForEvent('window'),
      runCommand(first.page, 'workbench.popoutGroup'),
    ])
    await expect(popout.getByTestId('panel-server')).toBeVisible()
    const size = await popoutContentSize(first.app)
    // The layout lists a window only once it is open, and is written after that.
    await expect
      .poll(
        async () => {
          const text = await run.layoutText()
          const layout: unknown = text === undefined ? undefined : JSON.parse(text)
          const groups = (layout as { dockview?: { popoutGroups?: unknown[] } } | undefined)
            ?.dockview?.popoutGroups
          return groups?.length ?? 0
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0)
    await first.app.close()

    const second = await run.launch()
    await expect.poll(() => second.app.windows().length, { timeout: 15_000 }).toBe(2)
    const reopened = second.app.windows().find((window) => window !== second.page)
    await expect(reopened!.getByTestId('panel-server')).toBeVisible()
    const sizeAgain = await popoutContentSize(second.app)
    expect(Math.abs(sizeAgain.width - size.width)).toBeLessThanOrEqual(2)
    expect(Math.abs(sizeAgain.height - size.height)).toBeLessThanOrEqual(2)

    await reopened!.close()
    await expect.poll(() => second.app.windows().length).toBe(1)
    await expect(second.page.getByTestId('panel-server')).toBeVisible()
    expect(run.errors).toEqual([])
  } finally {
    await run.dispose()
  }
})
