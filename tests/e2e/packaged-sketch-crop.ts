import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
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
      await (
        await picker
      ).setFiles({
        name: 'synthetic-stripes.png',
        mimeType: 'image/png',
        buffer: Buffer.from(STRIPES, 'base64'),
      })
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
      await back.press('Enter')
      await expect(trigger).toBeFocused()
      await expect(full).toBeVisible()
      await expect(page.getByTestId('sample-region-selected')).toHaveAttribute('width', '32')
      await page.getByRole('button', { name: 'Back to drawing' }).click()
      await expect(page.getByTestId('sketch-canvas')).toBeVisible()
      await expect(board.locator('polyline')).toHaveCount(2)
      await expect(crop).toHaveCount(0)
    } finally {
      await app?.close().catch(() => {})
      await rm(fresh, { recursive: true, force: true, maxRetries: 10 })
    }
  })
}
