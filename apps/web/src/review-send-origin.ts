import type { PanelWindowLocation } from '@braskit/workbench'
import { useLayoutEffect, useRef, useState } from 'react'

// A callback captured for a different document or an earlier docking must never authorize a send.
export function useReviewSendOrigin(location: PanelWindowLocation | undefined) {
  const [view, setView] = useState(() => ({ location, outside: true }))
  const active = useRef<typeof view | null>(null)
  useLayoutEffect(() => {
    let live = true
    const update = (outside: boolean) => {
      if (!live) return
      const next = { location, outside }
      active.current = next
      setView(next)
    }
    const off = location?.onChange(update)
    update(location?.isPoppedOut() !== false)
    return () => {
      live = false
      active.current = null
      off?.()
    }
  }, [location])
  return {
    outside: view.location !== location || view.outside || location?.isPoppedOut() !== false,
    permits: () =>
      active.current === view &&
      view.location === location &&
      !view.outside &&
      location?.isPoppedOut() === false,
  }
}
