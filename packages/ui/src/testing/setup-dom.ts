// Stubs for what Radix and cmdk call and jsdom does not implement. Test setup files also run
// for tests without a DOM, where this module does nothing.

// jsdom of Vitest lists some properties it does not implement, with the value undefined, so a
// property that is only present by name still counts as missing.
function stub(target: object, name: string, value: unknown): void {
  if (!(name in target) || (target as Record<string, unknown>)[name] === undefined)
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
