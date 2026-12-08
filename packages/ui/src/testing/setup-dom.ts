// Stubs for what Radix and cmdk call and jsdom does not implement. Test setup files also run
// for tests without a DOM, where this module does nothing.

function stub(target: object, name: string, value: unknown): void {
  if (!(name in target))
    Object.defineProperty(target, name, { configurable: true, writable: true, value })
}

if (typeof window !== 'undefined') {
  stub(
    window,
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  stub(Element.prototype, 'scrollIntoView', () => {})
  stub(Element.prototype, 'hasPointerCapture', () => false)
  stub(Element.prototype, 'setPointerCapture', () => {})
  stub(Element.prototype, 'releasePointerCapture', () => {})
  stub(window, 'matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }))
}
