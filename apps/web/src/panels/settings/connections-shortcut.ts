// A one-shot keyboard destination for the current workbench, never saved in the layout.
// A fresh Settings panel can mount just after openPanel returns. An unrelated later mount
// must not claim an old click. The callback is only a heading focus, never an API action.
export function createConnectionsShortcut(now = () => performance.now()) {
  let target: (() => void) | null = null
  let expires: number | null = null
  let revealing = false
  function deliver() {
    if (!target || expires === null || revealing) return
    const deadline = expires
    expires = null
    if (now() <= deadline) target()
  }
  return {
    open(reveal: () => void) {
      expires = now() + 1000
      revealing = true
      try {
        reveal()
      } catch (error) {
        expires = null
        throw error
      } finally {
        revealing = false
      }
      deliver()
    },
    bind(focus: () => void) {
      target = focus
      deliver()
      return () => {
        if (target === focus) target = null
      }
    },
  }
}
