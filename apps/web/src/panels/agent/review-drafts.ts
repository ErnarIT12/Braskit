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
      const before = current.current
      const next = update(before)
      if (current.current !== before || next === before) return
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
    function localReady() {
      return (
        eligible &&
        liveRevision.current === revision &&
        !busy.current &&
        input.current?.isConnected === true &&
        input.current.ownerDocument === window.document &&
        !input.current.disabled &&
        input.current.value === '' &&
        (current.current[key] ?? '') === ''
      )
    }
    function ready() {
      return localReady() && sessions.getState().status === 'ready' && localReady()
    }
    return handoff.bind(key, client, () => {
      const ticket = ready() ? authority.capture() : null
      if (!ticket || !ready() || input.current !== ticket.root) return null
      return (text, permit) => {
        const before = current.current
        if (
          !ready() ||
          !authority.permits(ticket) ||
          !ready() ||
          current.current !== before ||
          input.current !== ticket.root
        )
          return false
        // Reserve the synchronous unsent-draft hold before the final external probe.
        // A refused copy releases only its own reservation.
        const reservation = held.current === null ? marker.hold() : null
        let consumed = false
        try {
          if (
            !localReady() ||
            current.current !== before ||
            input.current !== ticket.root ||
            !permit()
          )
            return false
          let copied = false
          setDrafts((old) => {
            // Only pure local refs remain after the final source permit.
            if (
              old !== before ||
              liveRevision.current !== revision ||
              (old[key] ?? '') !== '' ||
              input.current !== ticket.root ||
              busy.current
            )
              return old
            if (reservation && held.current === null) {
              held.current = reservation
              consumed = true
            }
            copied = true
            return { ...old, [key]: text }
          })
          return copied
        } finally {
          if (!consumed) reservation?.()
        }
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
