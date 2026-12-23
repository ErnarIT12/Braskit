import { resources } from '@braskit/i18n'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { setup, openSample, pickPng } from './sketch-test-host.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const show = () => screen.getByRole('button', { name: 'Preview selection' })
const back = () => screen.getByRole('button', { name: 'Back to selection' })
function corners(el: HTMLElement) {
  el.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
  fireEvent.click(el, { clientX: 60, clientY: 60 })
  fireEvent.click(el, { clientX: 120, clientY: 110 })
}
function bitmap(width: number, height: number) {
  return { width, height, close: vi.fn() }
}
function decoder() {
  const initial = bitmap(200, 100)
  const decode = vi.fn().mockResolvedValueOnce(initial)
  vi.stubGlobal('createImageBitmap', decode)
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D)
  return { decode, drawImage, initial }
}

test('shows only the sample artwork inside the exact viewBox; back preserves selection and focus', async () => {
  const h = setup('ru')
  const l = resources.ru.translation.panel.sketch.sample
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: l.open }))
  const surface = screen.getByRole('group', { name: l.title })
  const preview = screen.getByRole('button', { name: l.crop.open }) as HTMLButtonElement
  expect(preview.disabled).toBe(true)
  fireEvent.keyDown(surface, { key: 'Enter' })
  fireEvent.keyDown(surface, { key: 'ArrowLeft', shiftKey: true })
  fireEvent.keyDown(surface, { key: 'ArrowUp', shiftKey: true })
  fireEvent.keyDown(surface, { key: 'Enter' })
  preview.focus()
  await user.keyboard('{Enter}')
  const region = screen.getByRole('region', { name: l.crop.title })
  const image = within(region).getByRole('img', { name: l.crop.title })
  expect(image.getAttribute('viewBox')).toBe('568 368 32 32')
  expect(image.querySelector('circle, [data-testid], foreignObject')).toBeNull()
  expect(within(region).getByText(l.mock)).toBeTruthy()
  expect(document.activeElement).toBe(within(region).getByRole('button', { name: l.crop.back }))
  await user.keyboard('{Enter}')
  expect(screen.queryByRole('region', { name: l.crop.title })).toBeNull()
  expect(screen.getByTestId('sample-region-selected').getAttribute('x')).toBe('568')
  expect(document.activeElement).toBe(preview)
  expect(h.boards.get('alpha')).toEqual([])
})

test('uses the cleaned original PNG, exact pixel offsets and separate bounded crop canvas', async () => {
  const h = setup()
  const f = decoder()
  const sliced = bitmap(20, 17)
  f.decode.mockResolvedValueOnce(sliced)
  await openSample()
  pickPng()
  const full = await screen.findByRole('group', { name: 'Local PNG preview' })
  corners(full)
  expect(f.decode).toHaveBeenCalledTimes(1)
  await userEvent.click(show())
  const cropped = (await screen.findByRole('img', { name: 'Selected region' })) as HTMLCanvasElement
  expect(cropped.width).toBe(20)
  expect(cropped.height).toBe(17)
  expect(f.decode.mock.calls[1]).toEqual([
    f.decode.mock.calls[0]?.[0],
    20,
    3,
    20,
    17,
    { resizeWidth: 20, resizeHeight: 17, resizeQuality: 'high' },
  ])
  expect(f.drawImage).toHaveBeenLastCalledWith(sliced, 0, 0)
  expect(sliced.close).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/20 × 17 source pixels at \(20, 3\)/)).toBeTruthy()
  expect(screen.queryByText('should-not-be-displayed.png')).toBeNull()
  await userEvent.click(back())
  expect(cropped.width).toBe(1)
  expect(screen.getByRole('status').textContent).toContain('Selected area: 20 × 17')
  expect(h.call).toHaveBeenCalledTimes(1)
})

test.each(['project', 'round-trip popout', 'connection', 'back', 'unmount'])(
  'discards an unfinished crop after %s',
  async (change) => {
    const h = setup()
    const f = decoder()
    let done: (image: object) => void = () => {}
    f.decode.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve
        }),
    )
    await openSample()
    pickPng()
    corners(await screen.findByRole('group', { name: 'Local PNG preview' }))
    await userEvent.click(show())
    expect(await screen.findByText('Preparing the selected region…')).toBeTruthy()
    const thumbnail = screen.getByTestId('sketch-crop-raster') as HTMLCanvasElement
    if (change === 'project') h.choose('beta')
    else if (change === 'round-trip popout')
      act(() => {
        h.move(true)
        h.move(false)
      })
    else if (change === 'connection')
      act(() => {
        const old = h.connection.getState()
        h.connection.setState({ status: 'connecting', attempt: 1 }, true)
        h.connection.setState(old, true)
      })
    else if (change === 'back') await userEvent.click(back())
    else h.unmount()
    const late = bitmap(20, 17)
    await act(async () => done(late))
    await waitFor(() => expect(late.close).toHaveBeenCalledTimes(1))
    expect(f.drawImage).toHaveBeenCalledTimes(1)
    expect(thumbnail.width).toBe(1)
    expect(screen.queryByRole('region', { name: 'Selected region' })).toBeNull()
    expect(h.boards.get('alpha')).toEqual([])
  },
)

test('reports decode failure without showing a stale thumbnail; the source and selection survive', async () => {
  setup()
  const f = decoder()
  f.decode.mockRejectedValueOnce(Error('private detail'))
  await openSample()
  pickPng()
  corners(await screen.findByRole('group', { name: 'Local PNG preview' }))
  await userEvent.click(show())
  expect((await screen.findByRole('alert')).textContent).toContain('Could not preview this region')
  expect(screen.queryByRole('img', { name: 'Selected region' })).toBeNull()
  expect(document.body.textContent).not.toContain('private detail')
  await userEvent.click(back())
  expect(screen.getByRole('status').textContent).toContain('20 × 17')
})
