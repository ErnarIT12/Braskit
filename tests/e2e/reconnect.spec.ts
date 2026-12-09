import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { createRun } from './support.ts'

// The part of the page this test uses. It is compiled without the DOM types.
type PageGlobals = {
  __reloadMarker?: number
  __statuses?: string[]
  document: {
    querySelector(selector: string): { dataset: Record<string, string | undefined> } | null
  }
  MutationObserver: new (callback: () => void) => {
    observe(target: unknown, options: { attributes: true; subtree: true; childList: true }): void
  }
}

async function serverPid(home: string): Promise<number> {
  const info = JSON.parse(await readFile(join(home, 'server.json'), 'utf8')) as { pid: number }
  return info.pid
}

test('the window reconnects to a restarted server without reloading', async () => {
  const run = createRun()
  await run.init()
  try {
    const { page } = await run.launch()
    // Records every status the connection goes through, so that a quick "reconnecting" is not missed
    // and nothing depends on when this test looks.
    await page.evaluate(() => {
      const globals = globalThis as unknown as PageGlobals
      globals.__reloadMarker = 1
      globals.__statuses = []
      const record = () => {
        const status = globals.document.querySelector('[data-testid="connection-status"]')?.dataset
          .status
        const seen = globals.__statuses
        if (status && seen && seen.at(-1) !== status) seen.push(status)
      }
      new globals.MutationObserver(record).observe(globals.document, {
        attributes: true,
        subtree: true,
        childList: true,
      })
      record()
    })
    const oldPid = await serverPid(run.home)
    process.kill(oldPid)

    // The window notices that the server is gone, and then it is connected again.
    await page.waitForFunction(() =>
      (globalThis as unknown as PageGlobals).__statuses?.some((status) => status !== 'open'),
    )
    await expect(page.locator('[data-testid="connection-status"][data-status="open"]')).toBeVisible(
      {
        timeout: 30_000,
      },
    )
    const { marker, statuses } = await page.evaluate(() => {
      const globals = globalThis as unknown as PageGlobals
      return { marker: globals.__reloadMarker, statuses: globals.__statuses }
    })
    // The same page the whole time: a reload would have cleared the marker.
    expect(marker).toBe(1)
    expect(statuses?.[0]).toBe('open')
    expect(statuses?.at(-1)).toBe('open')
    expect(statuses).toContain('reconnecting')
    await expect.poll(() => serverPid(run.home), { timeout: 10_000 }).not.toBe(oldPid)
    await expect(page.getByTestId('server-attempts')).not.toHaveText('0')
  } finally {
    await run.dispose()
  }
})
