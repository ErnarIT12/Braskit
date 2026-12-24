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

test('explicit named copy preserves exact bytes and requests only the accepted literal filename', async () => {
  vi.useFakeTimers()
  const { create, revoke } = stubDraftUrls()
  create.mockReturnValue('blob:named-fixture')
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const approval = { permits: () => true, current: () => true }
  expect(requestDraftDownload('a\r\n\u6e90\rnext', 'example.copy.ts', approval)).toBe(true)
  const anchor = click.mock.contexts[0] as HTMLAnchorElement
  expect(anchor.download).toBe('example.copy.ts')
  expect(anchor.getAttribute('href')).toBe('blob:named-fixture')
  const blob = create.mock.calls[0]?.[0] as Blob
  vi.runAllTimers()
  vi.useRealTimers()
  expect(await blob.text()).toBe('a\r\n\u6e90\rnext')
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:named-fixture')
})
test('invalid or lost named approval allocates no download, and URL callback retirement revokes once', () => {
  const { create, revoke } = stubDraftUrls()
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const live = { permits: () => true, current: () => true }
  expect(requestDraftDownload('text', '../bad.ts', live)).toBe(false)
  expect(requestDraftDownload('body', 'valid.ts')).toBe(false)
  expect(
    requestDraftDownload('text', 'valid.ts', { permits: () => false, current: () => false }),
  ).toBe(false)
  expect(create).not.toHaveBeenCalled()
  let allowed = true
  create.mockImplementation(() => {
    allowed = false
    return 'blob:retired-named'
  })
  expect(
    requestDraftDownload('text', 'valid.ts', { permits: () => allowed, current: () => allowed }),
  ).toBe(false)
  expect(click).not.toHaveBeenCalled()
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:retired-named')
})
test.each(['href', 'download', 'ping', 'connected'] as const)(
  'named copy refuses a final anchor %s mutation after timer allocation',
  (kind) => {
    const { create, revoke } = stubDraftUrls()
    create.mockReturnValue('blob:named-fixture')
    const anchor = document.createElement('a')
    vi.spyOn(document, 'createElement').mockReturnValueOnce(anchor)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.spyOn(window, 'setTimeout').mockImplementationOnce(() => {
      if (kind === 'href') anchor.href = 'https://example.invalid/not-a-blob'
      else if (kind === 'download') anchor.download = 'wrong.ts'
      else if (kind === 'ping') anchor.setAttribute('ping', 'https://example.invalid/no-request')
      else document.body.append(anchor)
      return window.setTimeout(() => {}, 0) as unknown as NodeJS.Timeout
    })
    try {
      expect(
        requestDraftDownload('text', 'valid.ts', { permits: () => true, current: () => true }),
      ).toBe(false)
      expect(click).not.toHaveBeenCalled()
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:named-fixture')
    } finally {
      anchor.remove()
    }
  },
)
