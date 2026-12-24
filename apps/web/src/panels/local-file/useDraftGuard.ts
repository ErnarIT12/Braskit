import { useCallback, useContext, useLayoutEffect, useRef } from 'react'
import { DraftMarkersContext, useDraftHold } from '../../project-switch/context.ts'
import type { LocalFile, State } from './local-draft-state.ts'

/** Publish a dirty hold before React commits a local edit, including the explicit Undo. */
export function useDraftGuard(state: State | null, files: readonly LocalFile[] | undefined) {
  const markers = useContext(DraftMarkersContext)
  const pending = useRef<(() => void) | null>(null)
  const release = useCallback(() => {
    const old = pending.current
    pending.current = null
    old?.()
  }, [])
  useDraftHold(files?.some((f) => f.draft !== f.original) ?? false, files)
  useLayoutEffect(release, [state, markers, release])
  useLayoutEffect(() => release, [markers, release])
  return {
    release,
    hold() {
      if (!markers) return
      const old = pending.current
      pending.current = markers.hold()
      old?.()
    },
  }
}
