import { afterEach, expect, test, vi } from 'vitest'
import { requestDraftDownload } from './download-draft.ts'
import { stubDraftUrls } from './download-test-urls.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('rejects unbounded or binary text before allocating a URL', () => {
  const { create } = stubDraftUrls()
  for (const text of ['x'.repeat(20_001), '\n'.repeat(400), '\0']) {
    expect(requestDraftDownload(text)).toBe(false)
  }
  expect(create).not.toHaveBeenCalled()
})

test('a maximal draft stays bounded in UTF-8 and revokes once after the click', async () => {
  vi.useFakeTimers()
  const text = '\u0800'.repeat(20_000)
  const { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:braskit-test')
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
    expect(revoke).not.toHaveBeenCalled()
  })
  expect(requestDraftDownload(text)).toBe(true)
  const blob = create.mock.calls[0]?.[0] as Blob
  expect(blob.size).toBe(60_000)
  expect(revoke).not.toHaveBeenCalled()
  vi.runAllTimers()
  vi.useRealTimers()
  expect(await blob.text()).toBe(text)
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
})

test('object URL creation failure is reported without creating a link', () => {
  const { create, revoke } = stubDraftUrls()
  create.mockImplementation(() => {
    throw new Error('fixture')
  })
  const element = vi.spyOn(document, 'createElement')
  expect(requestDraftDownload('text')).toBe(false)
  expect(element).not.toHaveBeenCalled()
  expect(revoke).not.toHaveBeenCalled()
})

test('element or timer failure releases the address and never requests a download', () => {
  const { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:braskit-test')
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.spyOn(document, 'createElement').mockImplementationOnce(() => {
    throw new Error('fixture')
  })
  expect(requestDraftDownload('text')).toBe(false)
  expect(click).not.toHaveBeenCalled()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
  revoke.mockClear()
  vi.spyOn(window, 'setTimeout').mockImplementationOnce(() => {
    throw new Error('fixture')
  })
  expect(requestDraftDownload('text')).toBe(false)
  expect(click).not.toHaveBeenCalled()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
})

test('a failed click cancels the timer and releases only once even if the callback runs', () => {
  vi.useFakeTimers()
  const { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:braskit-test')
  // Record cancellation but leave the callback pending to exercise its idempotence.
  const cancel = vi.spyOn(window, 'clearTimeout').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
    throw new Error('fixture')
  })
  expect(requestDraftDownload('text')).toBe(false)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
  vi.runAllTimers()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:braskit-test')
})
