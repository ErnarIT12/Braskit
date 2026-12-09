import '@braskit/ui/testing/setup-dom'

// jsdom has no matchMedia; the workbench follows the colour scheme of the system through it.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      matches: false,
      media,
      addEventListener() {},
      removeEventListener() {},
    }),
  })
}
