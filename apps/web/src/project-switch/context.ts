import { createContext, useContext, useLayoutEffect } from 'react'
import type { DraftMarkers } from './drafts.ts'

export const DraftMarkersContext = createContext<DraftMarkers | null>(null)

// The local dependencies re-arm the guard after another edit, even while already dirty.
// The context sees only a marker with no arguments; dependencies never leave the editor.
export function useDraftHold(dirty: boolean, localRevision: unknown, transition?: boolean) {
  const markers = useContext(DraftMarkersContext)
  useLayoutEffect(() => {
    if (dirty) return markers?.hold()
  }, [markers, dirty, localRevision, transition])
}
