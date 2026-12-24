import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import type { WebContents } from 'electron'
import { CONNECTED } from './support.ts'

type Launch = (
  staged: string,
  fresh: string,
  home: string,
  profile: string,
) => Promise<ElectronApplication>

// Offline 2400 x 64 RGB PNG. Red except x=1200..1263, y=32..63: white/blue one-pixel stripes.
// The 1200-unit source overview downscales these stripes. Cropping that overview cannot pass.
const STRIPES =
  'iVBORw0KGgoAAAANSUhEUgAACWAAAABACAIAAAARG9vcAAAClUlEQVR42u3ZsQkAQAgEweu/aT+wAwPhcWC4AjTcVAIAAAAAAAAc4QQAAAAAAAAgEAIAAAAAAAACIQAAAAAAACAQAgAAAAAAAAIhAAAAAAAAIBACAAAAAAAAAiEAAAAAAAAgEAIAAAAAAAACIQAAAAAAACAQAgAAAAAAAAIhAAAAAAAAIBACAAAAAACAQAgAAAAAAAAIhAAAAAAAAIBACAAAAAAAAAiEAAAAAAAAgEAIAAAAAAAACIQAAAAAAACAQAgAAAAAAAAIhAAAAAAAAIBACAAAAAAAAAiEAAAAAAAAgEAIAAAAAAAAAiEAAAAAAAAgEAIAAAAAAAACIQAAAAAAACAQAgAAAAAAAAIhAAAAAAAAIBACAAAAAAAAAiEAAAAAAAAgEAIAAAAAAAACIQAAAAPV8+36IAAAgEAIAACAQAgAAIBACAAAgEAIAACAQAgAACAQCoQAAAACIQAAAAKhQAgAACAQAgAAIBAKhAAAAAIhAAAAAqFACAAAIBACAAAgEAqEAAAAAiEAAAACoUAIAAAgEAIAACAQCoQAAAACIQAAAAKhQAgAACAQAgAAIBAKhAAAAAIhAAAAAiEAAAACIQAAAAIhAAAAAiEAAAACIQAAgEAIAACAQCgQAgAACIQAAAAIhAIhAACAQAgAAIBAKBACAAAIhAAAAAiEAiEAAIBACAAAgEAoEAIAAAiEAAAACIQCIQAAgEAIAACAQCgQAgAACIQAAAAIhAIhAACAQAgAAIBACAAAgEAIAACAQAgAAIBACAAAgEAIAAAgEAIAACAQCoQAAAACIQAAAAKhQAgAACAQAgAAIBAKhAAAAAIhAAAAAqFACAAAIBACAAAgEAqEAAAAAiEAAAACoUAIAACw7wH3AsN0HuVL+AAAAABJRU5ErkJggg=='

type Raster = {
  width: number
  height: number
  getContext(type: '2d'): {
    getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray }
  } | null
}

async function rasterPixels(raster: Locator): Promise<number[]> {
  return raster.evaluate((node) => {
    const surface = node as unknown as Raster
    if (surface.width !== 64 || surface.height !== 32)
      throw Error('Expected 64 × 32 annotation raster')
    const pixels = surface.getContext('2d')?.getImageData(0, 0, 64, 32).data
    if (!pixels || pixels.length !== 64 * 32 * 4) throw Error('Missing annotation pixels')
    return Array.from(pixels)
  })
}

async function decodedAnnotation(page: Page, bytes: Buffer) {
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect(bytes.readUInt32BE(16)).toBe(64)
  expect(bytes.readUInt32BE(20)).toBe(32)
  let offset = 8
  const kinds: string[] = []
  while (offset < bytes.length) {
    expect(offset + 12).toBeLessThanOrEqual(bytes.length)
    const length = bytes.readUInt32BE(offset)
    kinds.push(bytes.toString('ascii', offset + 4, offset + 8))
    offset += 12 + length
    expect(offset).toBeLessThanOrEqual(bytes.length)
  }
  expect(offset).toBe(bytes.length)
  expect(kinds[0]).toBe('IHDR')
  expect(kinds).toContain('IDAT')
  expect(kinds.at(-1)).toBe('IEND')
  expect(kinds.every((kind) => ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(kind))).toBe(true)
  return page.evaluate(
    async (encoded) => {
      const browser = globalThis as unknown as {
        createImageBitmap(blob: Blob): Promise<{ width: number; height: number; close(): void }>
        OffscreenCanvas: new (
          w: number,
          h: number,
        ) => {
          getContext(type: '2d'): {
            drawImage(image: { width: number; height: number }, x: number, y: number): void
            getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray }
          } | null
        }
      }
      const bitmap = await browser.createImageBitmap(
        new Blob([Uint8Array.from(encoded)], { type: 'image/png' }),
      )
      try {
        if (bitmap.width !== 64 || bitmap.height !== 32)
          throw Error('Unexpected annotated PNG dimensions')
        const context = new browser.OffscreenCanvas(64, 32).getContext('2d')
        if (!context) throw Error('Missing decode context')
        context.drawImage(bitmap, 0, 0)
        return Array.from(context.getImageData(0, 0, 64, 32).data)
      } finally {
        bitmap.close()
      }
    },
    [...bytes],
  )
}

export function registerPackagedSketchCropSmoke(launch: Launch) {
  test('staged Windows previews exact original PNG pixels without selection overlays', async () => {
    const staged = process.env.BRASKIT_STAGED_WINDOWS
    test.skip(
      process.platform !== 'win32' || !staged,
      'The Windows staging job provides the package',
    )
    if (!staged) throw new Error('Expected a staged Windows package')
    const fresh = await mkdtemp(join(tmpdir(), 'braskit-sketch-crop-'))
    let app: ElectronApplication | undefined
    try {
      app = await launch(staged, fresh, join(fresh, 'home'), join(fresh, 'profile'))
      const page = await app.firstWindow()
      await expect(page.locator(CONNECTED)).toBeVisible({ timeout: 25_000 })
      const original = join(fresh, 'synthetic-stripes.png')
      const originalBytes = Buffer.from(STRIPES, 'base64')
      await writeFile(original, originalBytes)
      const copy = join(fresh, 'preview-copy.png')
      const annotatedCopy = join(fresh, 'annotation-copy.png')
      const win = await app.browserWindow(page)
      const gate = await win.evaluateHandle(
        (win, targets) => {
          const state = { armed: 0, count: 0, result: 'waiting' }
          const contents: WebContents = win.webContents
          contents.session.on('will-download', (event, item, source) => {
            state.count++
            const target = targets[state.count - 1]
            if (
              state.armed !== state.count ||
              !target ||
              source !== contents ||
              !item.getURL().startsWith('blob:') ||
              item.getFilename() !== target.name
            ) {
              event.preventDefault()
              state.result = 'unexpected'
              return
            }
            item.setSavePath(target.path)
            item.once('done', (_event, result) => {
              state.result = result
            })
          })
          return state
        },
        [
          { name: 'braskit-selection.png', path: copy },
          { name: 'braskit-annotated-selection.png', path: annotatedCopy },
        ],
      )
      await page
        .getByRole('navigation', { name: 'Workbench tools' })
        .getByRole('button', { name: 'Sketch board' })
        .click()
      const board = page.getByRole('group', { name: 'Sketch board' })
      await page.getByRole('button', { name: 'Rectangle' }).click()
      await board.press('Enter')
      await board.press('Shift+ArrowRight')
      await board.press('Shift+ArrowDown')
      await board.press('Enter')
      await expect(board.locator('polyline')).toHaveAttribute(
        'points',
        '600,400 632,400 632,432 600,432 600,400',
      )
      await page.getByRole('button', { name: 'Arrow' }).click()
      await board.press('Enter')
      await board.press('Shift+ArrowRight')
      await board.press('Enter')
      await expect(board.locator('polyline')).toHaveCount(2)
      await page.getByRole('button', { name: 'Undo stroke' }).click()
      await expect(board.locator('polyline')).toHaveCount(1)
      await page.getByRole('button', { name: 'Redo stroke' }).click()
      await expect(board.locator('polyline')).toHaveCount(2)
      await page.getByRole('button', { name: 'Select a sample area' }).click()
      const picker = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Choose local PNG…' }).click()
      await (await picker).setFiles(original)
      const full = page.getByRole('group', { name: 'Local PNG preview' })
      await expect(full).toBeVisible()
      await full.press('Enter')
      await full.press('Shift+ArrowRight')
      await full.press('Shift+ArrowDown')
      await full.press('Enter')
      const trigger = page.getByRole('button', { name: 'Preview selection' })
      await trigger.press('Enter')
      const crop = page.getByTestId('sketch-crop-raster')
      await expect(crop).toBeVisible()
      await expect(
        page.getByText('Source preview only. Drawing board marks are not included.'),
      ).toBeVisible()
      await expect(page.getByText(/64 × 32 source pixels at \(1200, 32\)/)).toBeVisible()
      expect(
        await crop.evaluate((node) => {
          const raster = node as unknown as Raster
          if (raster.width !== 64 || raster.height !== 32) return false
          const pixels = raster.getContext('2d')?.getImageData(0, 0, 64, 32).data
          return (
            pixels?.length === 64 * 32 * 4 &&
            pixels.every((v, i) => v === (i % 4 >= 2 || Math.floor(i / 4) % 2 === 0 ? 255 : 0))
          )
        }),
      ).toBe(true)
      const back = page.getByRole('button', { name: 'Back to selection' })
      await expect(back).toBeFocused()
      const prepare = page.getByRole('button', { name: 'Prepare PNG copy', exact: true })
      const download = page.getByRole('button', { name: 'Download preview PNG', exact: true })
      const ready = page.getByText('PNG copy ready (64 × 32 pixels).', { exact: true })
      expect(await gate.evaluate((state) => state.count)).toBe(0)
      await expect(download).toBeDisabled()
      await prepare.click()
      await expect(ready).toBeVisible()
      expect(await gate.evaluate((state) => state.count)).toBe(0)
      await back.press('Enter')
      await expect(trigger).toBeFocused()
      await expect(full).toBeVisible()
      await expect(page.getByTestId('sample-region-selected')).toHaveAttribute('width', '32')
      await trigger.press('Enter')
      await expect(crop).toBeVisible()
      await expect(download).toBeDisabled()
      await expect(ready).toHaveCount(0)
      await prepare.click()
      await expect(ready).toBeVisible()
      expect(await gate.evaluate((state) => state.count)).toBe(0)
      await gate.evaluate((state) => {
        state.armed = 1
      })
      await download.click()
      await expect.poll(() => gate.evaluate((state) => state.result)).toBe('completed')
      expect(await gate.evaluate((state) => state.count)).toBe(1)
      const downloaded = await readFile(copy)
      expect(downloaded.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      expect(downloaded.readUInt32BE(16)).toBe(64)
      expect(downloaded.readUInt32BE(20)).toBe(32)
      const kinds: string[] = []
      let offset = 8
      while (offset < downloaded.length) {
        expect(offset + 12).toBeLessThanOrEqual(downloaded.length)
        const length = downloaded.readUInt32BE(offset)
        kinds.push(downloaded.toString('ascii', offset + 4, offset + 8))
        offset += 12 + length
        expect(offset).toBeLessThanOrEqual(downloaded.length)
      }
      expect(offset).toBe(downloaded.length)
      expect(kinds[0]).toBe('IHDR')
      expect(kinds).toContain('IDAT')
      expect(kinds.at(-1)).toBe('IEND')
      expect(kinds.every((kind) => ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(kind))).toBe(
        true,
      )
      expect(
        await page.evaluate(
          async (bytes) => {
            const browser = globalThis as unknown as {
              createImageBitmap(
                blob: Blob,
              ): Promise<{ width: number; height: number; close(): void }>
              OffscreenCanvas: new (
                w: number,
                h: number,
              ) => {
                getContext(type: '2d'): {
                  drawImage(image: { width: number; height: number }, x: number, y: number): void
                  getImageData(
                    x: number,
                    y: number,
                    w: number,
                    h: number,
                  ): { data: Uint8ClampedArray }
                } | null
              }
            }
            const bitmap = await browser.createImageBitmap(
              new Blob([Uint8Array.from(bytes)], { type: 'image/png' }),
            )
            try {
              if (bitmap.width !== 64 || bitmap.height !== 32) return false
              const context = new browser.OffscreenCanvas(64, 32).getContext('2d')
              if (!context) return false
              context.drawImage(bitmap, 0, 0)
              const pixels = context.getImageData(0, 0, 64, 32).data
              return (
                pixels.length === 64 * 32 * 4 &&
                pixels.every((v, i) => v === (i % 4 >= 2 || Math.floor(i / 4) % 2 === 0 ? 255 : 0))
              )
            } finally {
              bitmap.close()
            }
          },
          [...downloaded],
        ),
      ).toBe(true)
      const rawPixels = await rasterPixels(crop)
      await page.getByRole('button', { name: 'Annotate selection', exact: true }).click()
      const annotation = page.getByRole('region', { name: 'Annotated selection', exact: true })
      const surface = annotation.getByTestId('sketch-annotation-raster')
      await expect(surface).toBeVisible()
      await expect(surface).toHaveAccessibleName('Annotated selection canvas')
      const undo = annotation.getByRole('button', { name: 'Undo mark', exact: true })
      const redo = annotation.getByRole('button', { name: 'Redo mark', exact: true })
      const clearMarks = annotation.getByRole('button', { name: 'Clear marks', exact: true })
      const prepareMarked = annotation.getByRole('button', {
        name: 'Prepare annotated PNG',
        exact: true,
      })
      const downloadMarked = annotation.getByRole('button', {
        name: 'Download annotated PNG',
        exact: true,
      })
      const markedReady = annotation.getByText('Annotated PNG ready (64 × 32 pixels).', {
        exact: true,
      })
      expect(await rasterPixels(surface)).toEqual(rawPixels)
      await expect(prepareMarked).toBeDisabled()
      await expect(downloadMarked).toBeDisabled()

      async function placeCursor(x: number, y: number) {
        // From any valid cursor, these shifts clamp to the origin, then reach exact pixels.
        for (let i = 0; i < 8; i++) await surface.press('Shift+ArrowLeft')
        for (let i = 0; i < 4; i++) await surface.press('Shift+ArrowUp')
        for (let i = 0; i < x / 8; i++) await surface.press('Shift+ArrowRight')
        for (let i = 0; i < y / 8; i++) await surface.press('Shift+ArrowDown')
      }
      async function rectangle() {
        await annotation.getByRole('button', { name: 'Rectangle', exact: true }).click()
        await placeCursor(32, 16)
        await surface.press('Enter')
        await surface.press('Shift+ArrowRight')
        await surface.press('Shift+ArrowRight')
        await surface.press('Shift+ArrowDown')
        await surface.press('Enter')
      }
      async function arrow() {
        await annotation.getByRole('button', { name: 'Arrow', exact: true }).click()
        await placeCursor(48, 24)
        await surface.press('Enter')
        await surface.press('Shift+ArrowLeft')
        await surface.press('Shift+ArrowLeft')
        await surface.press('Shift+ArrowUp')
        await surface.press('Enter')
      }
      function outsideUnchanged(pixels: number[]) {
        return pixels.every((value, i) => {
          const x = Math.floor(i / 4) % 64
          const y = Math.floor(i / (64 * 4))
          return (x >= 28 && x <= 52 && y >= 12 && y <= 28) || value === rawPixels[i]
        })
      }
      await rectangle()
      await expect(undo).toBeEnabled()
      const rectanglePixels = await rasterPixels(surface)
      expect(rectanglePixels).not.toEqual(rawPixels)
      expect(outsideUnchanged(rectanglePixels)).toBe(true)
      await undo.click()
      expect(await rasterPixels(surface)).toEqual(rawPixels)
      await expect(redo).toBeEnabled()
      await redo.click()
      expect(await rasterPixels(surface)).toEqual(rectanglePixels)
      await prepareMarked.click()
      await expect(markedReady).toBeVisible()
      expect(await gate.evaluate((state) => state.count)).toBe(1)
      await arrow()
      await expect(downloadMarked).toBeDisabled()
      await expect(markedReady).toHaveCount(0)
      const markedPixels = await rasterPixels(surface)
      expect(markedPixels).not.toEqual(rectanglePixels)
      expect(outsideUnchanged(markedPixels)).toBe(true)
      // The arrow crosses the rectangle's interior: observe a changed interior pixel, not just its outline.
      expect(
        markedPixels.some((value, i) => {
          const x = Math.floor(i / 4) % 64
          const y = Math.floor(i / (64 * 4))
          return x >= 36 && x <= 44 && y >= 18 && y <= 22 && value !== rectanglePixels[i]
        }),
      ).toBe(true)
      await prepareMarked.click()
      await expect(markedReady).toBeVisible()
      expect(await gate.evaluate((state) => state.count)).toBe(1)
      await clearMarks.click()
      expect(await rasterPixels(surface)).toEqual(rawPixels)
      await expect(markedReady).toHaveCount(0)
      await expect(prepareMarked).toBeDisabled()
      await expect(downloadMarked).toBeDisabled()
      expect(await gate.evaluate((state) => state.count)).toBe(1)
      await rectangle()
      await arrow()
      expect(await rasterPixels(surface)).toEqual(markedPixels)
      await prepareMarked.click()
      await expect(markedReady).toBeVisible()
      expect(await gate.evaluate((state) => state.count)).toBe(1)
      await gate.evaluate((state) => {
        state.armed = 2
        state.result = 'waiting'
      })
      await downloadMarked.click()
      await expect.poll(() => gate.evaluate((state) => state.result)).toBe('completed')
      expect(await gate.evaluate((state) => state.count)).toBe(2)
      expect(await decodedAnnotation(page, await readFile(annotatedCopy))).toEqual(markedPixels)
      await annotation
        .getByRole('button', { name: 'Back to unmarked preview', exact: true })
        .click()
      await expect(crop).toBeVisible()
      expect(await rasterPixels(crop)).toEqual(rawPixels)
      await expect(annotation).toHaveCount(0)
      await expect(download).toBeDisabled()
      expect(await readFile(original)).toEqual(originalBytes)
      await back.press('Enter')
      await expect(trigger).toBeFocused()
      await page.getByRole('button', { name: 'Back to drawing' }).click()
      await expect(page.getByTestId('sketch-canvas')).toBeVisible()
      await expect(board.locator('polyline')).toHaveCount(2)
      await expect(crop).toHaveCount(0)
      expect(await gate.evaluate((state) => state.count)).toBe(2)
    } finally {
      await app?.close().catch(() => {})
      await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
    }
  })
}
