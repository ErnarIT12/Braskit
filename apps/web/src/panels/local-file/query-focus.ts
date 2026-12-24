import { useLayoutEffect, type RefObject } from 'react'

/** Allow only the initiating control, its replacement query, or the body after removal. */
export function ownsQueryFocus(input: HTMLInputElement, origin: Element | null): boolean {
  const active = document.activeElement
  return (
    active === origin ||
    active === input ||
    (active === document.body && origin?.isConnected === false)
  )
}

/** Consume at most once, after the exact child or its parent's publication of the editor. */
export function useEditorCommitFocus<T>({
  pending,
  indentCommit,
  editorCommit,
  attempt,
}: {
  pending: RefObject<T | null>
  indentCommit: RefObject<(() => void) | null>
  editorCommit: RefObject<(() => void) | null>
  attempt(item: T): 'consumed' | 'defer'
}) {
  useLayoutEffect(() => {
    let focus = pending.current
    pending.current = null
    function run(final: boolean) {
      if (!focus) return
      const item = focus
      // Clear before entering the callback; only a pre-native unavailable source may defer.
      focus = null
      if (attempt(item) === 'defer' && !final) focus = item
    }
    const committed = () => {
      indentCommit.current?.()
      run(true)
    }
    editorCommit.current = committed
    run(false)
    return () => {
      focus = null
      if (editorCommit.current === committed) editorCommit.current = null
    }
  })
}
