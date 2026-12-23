import type { CollectionStore } from '@braskit/client-core'
import type { AgentSession } from '@braskit/contracts'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { DraftMarkersContext, useDraftHold } from '../../project-switch/context.ts'
import { useHandoffScope } from '../../review-handoff/scope.ts'

type Drafts = Record<string, string>

export function useReviewDrafts({
  eligible,
  pending,
  location,
  busy,
  sessions,
}: {
  eligible: boolean
  pending: boolean
  location: PanelWindowLocation | undefined
  busy: RefObject<boolean>
  sessions: CollectionStore<AgentSession>
}) {
  const [drafts, setView] = useState<Drafts>({})
  const current = useRef(drafts)
  const input = useRef<HTMLTextAreaElement>(null)
  const { handoff, authority, projectId, client } = useHandoffScope(location, input)
  const [revision, setRevision] = useState(() => ({}))
  const liveRevision = useRef(revision)
  const retire = useCallback(() => {
    if (!handoff) return
    const next = {}
    liveRevision.current = next
    setRevision(next)
    handoff.invalidate()
  }, [handoff])

  // Every ordinary draft mutation and the handoff use the same synchronous compare-and-set state.
  const setDrafts = useCallback(
    (update: (old: Drafts) => Drafts) => {
      const next = update(current.current)
      if (next === current.current) return
      current.current = next
      setView(next)
      retire()
    },
    [retire],
  )
  const markers = useContext(DraftMarkersContext)
  const held = useRef<(() => void) | null>(null)
  useDraftHold(pending || Object.values(drafts).some((text) => text.length !== 0), drafts, pending)
  useLayoutEffect(() => {
    // The committed ordinary draft hold is installed before releasing the synchronous one.
    held.current?.()
    held.current = null
  }, [drafts, pending, markers])
  useLayoutEffect(
    () => () => {
      held.current?.()
      held.current = null
    },
    [markers],
  )
  useLayoutEffect(() => {
    if (!handoff) return
    const offAuthority = authority.subscribe(retire)
    const offSessions = sessions.subscribe((next, previous) => {
      if (next.status !== previous.status) retire()
    })
    return () => {
      offAuthority()
      offSessions()
    }
  }, [handoff, authority, sessions, retire])
  useLayoutEffect(() => {
    if (!handoff || !projectId || !markers) return
    const key = projectId
    const marker = markers
    function ready() {
      return (
        eligible &&
        liveRevision.current === revision &&
        !busy.current &&
        sessions.getState().status === 'ready' &&
        input.current?.isConnected === true &&
        !input.current.disabled &&
        input.current.value === '' &&
        (current.current[key] ?? '') === ''
      )
    }
    return handoff.bind(key, client, () => {
      const ticket = ready() ? authority.capture() : null
      if (!ticket) return null
      return (text) => {
        if (!ready() || !authority.permits(ticket)) return false
        // A project switch in the same batch must already see this unsent draft.
        held.current ??= marker.hold()
        setDrafts((old) => ({ ...old, [key]: text }))
        return true
      }
    })
  }, [
    handoff,
    authority,
    projectId,
    client,
    markers,
    busy,
    sessions,
    eligible,
    revision,
    setDrafts,
  ])
  return { drafts, setDrafts, retire, input }
}
