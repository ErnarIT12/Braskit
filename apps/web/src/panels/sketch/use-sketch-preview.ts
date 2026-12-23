import type { PanelHostApi } from '@braskit/workbench'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'

/** A preview belongs to one explicit opening in the connected main document, not to board history. */
export function useSketchPreview(location: PanelHostApi['windowLocation']) {
  const session = useSession()
  const connection = useConnection()
  const project = useWorkbenchProject()
  const owner = useMemo(() => ({}), [session, connection, project, location])
  const [ticket, setTicket] = useState<{ owner: object } | null>(null)
  const active = useRef<typeof ticket>(null)
  const [outside, setOutside] = useState(() => location?.isPoppedOut() ?? true)
  const scrub = useRef<(() => void) | null>(null)
  const close = useCallback(() => {
    active.current = null
    scrub.current?.()
    setTicket(null)
  }, [])
  useLayoutEffect(() => {
    close()
    const update = (poppedOut: boolean) => {
      if (poppedOut) close()
      setOutside(poppedOut)
    }
    const offLocation = location?.onChange(update)
    update(location?.isPoppedOut() ?? true)
    // Invalidate synchronously, including disconnect/reconnect or popout/return in one render.
    const offConnection = session.connection.subscribe(close)
    return () => {
      active.current = null
      offLocation?.()
      offConnection()
    }
  }, [owner, location, session, close])
  const live = useCallback(
    () =>
      ticket !== null &&
      active.current === ticket &&
      ticket.owner === owner &&
      !!location &&
      !location.isPoppedOut() &&
      session.connection.getState() === connection,
    [ticket, owner, location, session, connection],
  )
  function open(button: HTMLButtonElement) {
    if (
      !location ||
      location.isPoppedOut() ||
      !button.isConnected ||
      button.ownerDocument.defaultView !== window ||
      connection !== session.connection.getState()
    )
      return
    const next = { owner }
    active.current = next
    setTicket(next)
  }
  return { scrub, visible: ticket?.owner === owner && !outside, outside, open, close, live }
}
