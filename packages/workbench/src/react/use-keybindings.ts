import type { DockviewApi } from 'dockview-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { matchBinding, type ResolvedBinding } from '../keybindings.ts'

/** True when typing would go into the target: shortcuts that clash with typing stay silent. */
export function isEditableTarget(target: EventTarget | null): boolean {
  // Elements of a popout come from another realm, so instanceof is no use here.
  if (!target || !('closest' in target) || typeof target.closest !== 'function') return false
  const field = (target as Element).closest('input, textarea, select, [contenteditable]')
  return field !== null && field.getAttribute('contenteditable') !== 'false'
}

/**
 * Listens for shortcuts in every document that is given: the main window and each popout.
 * `run` answers whether the command took the key; only then is the event consumed.
 *
 * Whoever wants a key for something else, such as the editor of shortcuts, can handle it earlier
 * and call preventDefault: handled events are skipped.
 */
export function useKeybindings(
  documents: readonly Document[],
  bindings: readonly ResolvedBinding[],
  run: (command: string) => boolean,
): void {
  const latest = useRef({ bindings, run })
  latest.current = { bindings, run }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const match = matchBinding(event, latest.current.bindings, {
        // Outside a shadow root the event target is the host, so the innermost element is used.
        editable: isEditableTarget(event.composedPath()[0] ?? event.target),
      })
      if (!match || !latest.current.run(match.command)) return
      event.preventDefault()
      event.stopPropagation()
    }
    // Capture, so that panels and dialogs see the key only if no shortcut took it.
    for (const target of documents) target.addEventListener('keydown', onKeyDown, true)
    return () => {
      for (const target of documents) target.removeEventListener('keydown', onKeyDown, true)
    }
  }, [documents])
}

/** The main document followed by the document of every popout window that is open. */
export function useWindowDocuments(api: DockviewApi | null): readonly Document[] {
  const [popouts, setPopouts] = useState<readonly Document[]>([])
  useEffect(() => {
    if (!api) return
    // Read the current set each time: a closing window is already gone from it, which the
    // event itself could no longer tell.
    const sync = () =>
      setPopouts(api.getPopouts().flatMap((popout) => popout.window?.document ?? []))
    sync()
    const added = api.onDidAddPopoutGroup(sync)
    const removed = api.onDidRemovePopoutGroup(sync)
    return () => {
      added.dispose()
      removed.dispose()
    }
  }, [api])
  return useMemo(() => [document, ...popouts], [popouts])
}
