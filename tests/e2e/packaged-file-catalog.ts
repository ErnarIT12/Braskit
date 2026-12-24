import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import type { WebContents } from 'electron'
import { CONNECTED } from './support.ts'

type Launch = (
  staged: string,
  fresh: string,
  home: string,
  profile: string,
) => Promise<ElectronApplication>

export function registerPackagedFileCatalogSmoke(launch: Launch) {
  test('staged Windows selected files read one explicit row and forget unopened files on scope change', async () => {
    const staged = process.env.BRASKIT_STAGED_WINDOWS
    test.skip(
      process.platform !== 'win32' || !staged,
      'The Windows staging job provides the package',
    )
    if (!staged) throw Error('Expected a staged Windows package')
    test.setTimeout(120_000)
    const fresh = await mkdtemp(join(tmpdir(), 'braskit-selected-catalog-'))
    const home = join(fresh, 'home')
    const profile = join(fresh, 'profile')
    const alpha = 'Alpha catalog'
    const beta = 'Beta catalog'
    const names = ['catalog-a.txt', 'catalog-b.txt'] as const
    const paths = names.map((name) => join(fresh, alpha, name))
    const contents = ['<catalog-secret-a>\r\nA only 😀', '<catalog-secret-b>\nB only'] as const
    const shown = contents.map((text) => text.replace(/\r\n/g, '\n'))
    const forbiddenMethods = new Set([
      'agent.session.create',
      'agent.message.send',
      'agent.turn.retry',
      'agent.reviewBatch.start',
      'draftCoding.start',
      'draftCoding.advance',
      'draftCoding.parallelStart',
      'draftCoding.parallelAdvance',
    ])
    let app: ElectronApplication | undefined
    let calls = 0
    let forbidden = 0

    async function open() {
      const desktop = await launch(staged!, fresh, home, profile)
      app = desktop
      expect(await desktop.evaluate(({ app }) => app.isPackaged)).toBe(true)
      const page = await desktop.firstWindow()
      // Observe only call types on the isolated package's own loopback. Do not retain frame data.
      page.on('websocket', (socket) => {
        if (!/^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(socket.url())) return
        socket.on('framesent', ({ payload }) => {
          if (typeof payload !== 'string') return
          try {
            const data = JSON.parse(payload) as { type?: unknown; method?: unknown } | null
            if (data?.type !== 'call') return
            calls++
            if (typeof data.method === 'string' && forbiddenMethods.has(data.method)) forbidden++
          } catch {
            return
          }
        })
      })
      await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
      await page.reload()
      await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
      const win = await desktop.browserWindow(page)
      const gate = await win.evaluateHandle((win) => {
        const state = { count: 0 }
        const contents: WebContents = win.webContents
        contents.session.on('will-download', (event) => {
          state.count++
          event.preventDefault()
        })
        return state
      })
      // Preserve native calls and count only, never retain the File, its path or its bytes.
      // Actual readLocalText uses File.slice and FileReader.readAsArrayBuffer.
      const readSpy = await page.evaluateHandle(([a, b]) => {
        type NamedFile = { name: string }
        const browser = globalThis as unknown as {
          File: { prototype: { slice(this: NamedFile, ...args: unknown[]): unknown } }
          FileReader: { prototype: { readAsArrayBuffer(this: unknown, blob: unknown): void } }
        }
        const state = { a: 0, b: 0, reads: 0 }
        const slice = browser.File.prototype.slice
        browser.File.prototype.slice = function (this: NamedFile, ...args: unknown[]) {
          if (this.name === a) state.a++
          else if (this.name === b) state.b++
          return slice.apply(this, args)
        }
        const read = browser.FileReader.prototype.readAsArrayBuffer
        browser.FileReader.prototype.readAsArrayBuffer = function (this: unknown, blob: unknown) {
          state.reads++
          read.call(this, blob)
        }
        return state
      }, names)
      const observed = () => readSpy.evaluate((state) => state)
      const tools = page.getByRole('navigation', { name: 'Workbench tools' })
      const picker = page.getByRole('combobox', { name: 'Workbench project' })
      const local = page.getByTestId('panel-local-file')
      const catalog = local.getByRole('region', { name: 'Selected files', exact: true })
      const draft = local.getByRole('textbox', { name: 'Local draft', exact: true })
      const row = (i: 0 | 1) =>
        catalog.getByRole('button', {
          name: 'Open selected ' + (i + 1) + '. ' + names[i],
          exact: true,
        })
      const warning = page.getByRole('alertdialog', { name: 'Switch workbench?' })
      async function selectCatalog() {
        const chooser = page.waitForEvent('filechooser')
        await local.getByLabel('Browse selected files', { exact: true }).click()
        await (await chooser).setFiles(paths)
        await expect(row(0)).toBeEnabled()
        await expect(row(1)).toBeEnabled()
      }
      async function openRow(i: 0 | 1) {
        await row(i).click()
        await expect(local.getByTestId('local-file-name')).toHaveText(names[i])
        await expect(draft).toHaveValue(shown[i]!)
      }
      async function openLocal(name: string) {
        await expect(picker.locator('option:checked')).toHaveText(name)
        await expect(tools).toBeVisible()
        await tools.getByRole('button', { name: 'Local file', exact: true }).click()
        await expect(local).toBeVisible()
      }
      async function empty() {
        await expect(draft).toHaveCount(0)
        await expect(local.getByTestId('local-file-name')).toHaveCount(0)
        await expect(catalog.getByRole('button', { name: /^Open selected / })).toHaveCount(0)
      }
      async function noEffects() {
        expect(await gate.evaluate((state) => state.count)).toBe(0)
        expect(forbidden).toBe(0)
        await expect(page.getByTestId('panel-agent')).toHaveCount(0)
        expect(await readFile(paths[0]!)).toEqual(Buffer.from(contents[0]))
        expect(await readFile(paths[1]!)).toEqual(Buffer.from(contents[1]))
      }
      return {
        desktop,
        page,
        tools,
        picker,
        local,
        catalog,
        draft,
        row,
        warning,
        observed,
        selectCatalog,
        openRow,
        openLocal,
        empty,
        noEffects,
      }
    }

    try {
      await mkdir(join(fresh, alpha))
      await mkdir(join(fresh, beta))
      await writeFile(paths[0]!, contents[0])
      await writeFile(paths[1]!, contents[1])
      const current = await open()
      await current.tools.getByRole('button', { name: 'Projects', exact: true }).click()
      for (const name of [alpha, beta]) {
        await current.desktop.evaluate(
          ({ dialog }, selected) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
          },
          join(fresh, name),
        )
        await current.page
          .getByTestId('panel-projects')
          .getByRole('button', { name: 'Add project…' })
          .first()
          .click()
        await expect(current.picker.getByRole('option', { name, exact: true })).toBeEnabled()
        await expect(
          current.page
            .getByTestId('panel-projects')
            .getByTestId('project-row')
            .filter({ has: current.page.getByText(name, { exact: true }) }),
        ).toHaveAttribute('data-inspection', 'ok')
      }
      await current.picker.selectOption({ label: alpha })
      await current.openLocal(alpha)
      await current.empty()
      await expect.poll(() => calls).toBeGreaterThan(0)
      await current.selectCatalog()
      await expect(current.draft).toHaveCount(0)
      await expect(current.local.getByTestId('local-file-name')).toHaveCount(0)
      await expect(current.local).not.toContainText('catalog-secret-a')
      await expect(current.local).not.toContainText('catalog-secret-b')
      expect(await current.observed()).toEqual({ a: 0, b: 0, reads: 0 })
      await current.openRow(1)
      await expect(current.row(0)).toBeEnabled()
      await expect(current.row(1)).toHaveCount(0)
      expect(await current.observed()).toEqual({ a: 0, b: 1, reads: 1 })
      await current.openRow(0)
      await expect(
        current.local
          .getByRole('combobox', { name: 'Open files', exact: true })
          .getByRole('option'),
      ).toHaveCount(2)
      await expect(current.catalog.getByRole('button', { name: /^Open selected / })).toHaveCount(0)
      expect(await current.observed()).toEqual({ a: 1, b: 1, reads: 2 })
      await current.noEffects()

      // A clean draft plus one still-unopened handle must not require discard confirmation.
      await current.local.getByRole('button', { name: 'Clear all files', exact: true }).click()
      await current.empty()
      await current.selectCatalog()
      await current.openRow(1)
      await expect(current.row(0)).toBeEnabled()
      await current.picker.selectOption({ label: beta })
      await current.openLocal(beta)
      await expect(current.warning).toHaveCount(0)
      await current.empty()
      await current.picker.selectOption({ label: alpha })
      await current.openLocal(alpha)
      await current.empty()
      expect(await current.observed()).toEqual({ a: 1, b: 2, reads: 3 })

      // A dirty actual draft keeps its explicit unopened catalog when staying, but not switching.
      await current.selectCatalog()
      await current.openRow(0)
      await current.draft.fill('edited privately')
      await expect(current.draft).toHaveValue('edited privately')
      await current.picker.selectOption({ label: beta })
      await expect(current.warning).toBeVisible()
      await current.warning.getByRole('button', { name: 'Stay here', exact: true }).click()
      await expect(current.warning).toHaveCount(0)
      await expect(current.picker.locator('option:checked')).toHaveText(alpha)
      await expect(current.draft).toHaveValue('edited privately')
      await expect(current.row(1)).toBeEnabled()
      await current.picker.selectOption({ label: beta })
      await expect(current.warning).toBeVisible()
      await current.warning.getByRole('button', { name: 'Discard and switch', exact: true }).click()
      await current.openLocal(beta)
      await current.empty()
      await current.picker.selectOption({ label: alpha })
      await current.openLocal(alpha)
      await current.empty()
      expect(await current.observed()).toEqual({ a: 2, b: 2, reads: 4 })

      // Restart with one clean draft and one unopened handle. Neither survives process exit.
      await current.selectCatalog()
      await current.openRow(1)
      await expect(current.row(0)).toBeEnabled()
      expect(await current.observed()).toEqual({ a: 2, b: 3, reads: 5 })
      await current.noEffects()
      await current.desktop.close()
      app = undefined
      const restored = await open()
      await expect(restored.picker).toHaveValue('')
      await restored.picker.selectOption({ label: alpha })
      await restored.openLocal(alpha)
      await restored.empty()
      expect(await restored.observed()).toEqual({ a: 0, b: 0, reads: 0 })
      await restored.noEffects()
    } finally {
      await app?.close().catch(() => {})
      await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
    }
  })
}
