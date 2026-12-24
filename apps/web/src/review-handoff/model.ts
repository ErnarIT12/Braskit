import { MAX_AGENT_MESSAGE_TEXT } from '@braskit/contracts'
import { createLocalReplacementBroker } from './replacement-broker.ts'
import { textareaDisplayValue } from './selection-text.ts'

export { textareaDisplayValue } from './selection-text.ts'

export type TextSelection = { start: number; end: number; text: string }

export function validReviewHandoffText(text: string): boolean {
  return (
    text.length <= MAX_AGENT_MESSAGE_TEXT &&
    text.trim().length > 0 &&
    text.isWellFormed() &&
    !text.includes('\0')
  )
}

/** Selection offsets address the displayed textarea value, including its normalized line breaks. */
export function selectedReviewText(
  draft: string,
  displayed: string,
  start: number,
  end: number,
): TextSelection | null {
  if (
    displayed !== textareaDisplayValue(draft) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > displayed.length
  )
    return null
  const text = displayed.slice(start, end)
  return validReviewHandoffText(text) ? { start, end, text } : null
}

type Accept = (text: string, permit: () => boolean) => boolean
export type HandoffOffer = {
  confirm(text: string, sourceStillLive: () => boolean): boolean
}

/** Only target bindings and invalidation listeners live here, never any selected text or queue. */
export function createReviewHandoff(projectId: string, client: object) {
  const targets = new Map<symbol, () => Accept | null>()
  const replacement = createLocalReplacementBroker(projectId, client)
  const listeners = new Set<() => void>()
  let revision = {}
  let active = true
  function invalidate() {
    revision = {}
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {}
    }
  }
  function matches(project: string | null, session: object) {
    return active && project === projectId && session === client
  }
  return {
    matches,
    replacement,
    invalidate,
    retire() {
      if (!active) return
      active = false
      replacement.retire()
      targets.clear()
      invalidate()
      listeners.clear()
    },
    subscribe(listener: () => void) {
      if (!active) return () => {}
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    bind(project: string, session: object, prepare: () => Accept | null) {
      if (!matches(project, session)) return () => {}
      const token = Symbol()
      targets.set(token, prepare)
      invalidate()
      return () => {
        if (targets.delete(token)) invalidate()
      }
    },
    offer(project: string | null, session: object): HandoffOffer | null {
      if (!matches(project, session) || targets.size !== 1) return null
      const target = targets.values().next().value
      const lease = revision
      let accept: Accept | null | undefined
      try {
        accept = target?.()
      } catch {
        return null
      }
      if (!accept || !active || revision !== lease) return null
      let unused = true
      return {
        confirm(text, sourceStillLive) {
          if (!unused) return false
          unused = false
          let revoked = false
          const permit = () => {
            try {
              if (
                !revoked &&
                active &&
                revision === lease &&
                sourceStillLive() &&
                active &&
                revision === lease
              )
                return true
            } catch {}
            revoked = true
            return false
          }
          if (!validReviewHandoffText(text) || !permit()) return false
          try {
            return accept(text, permit)
          } catch {
            return false
          }
        },
      }
    },
  }
}

/** Invoked only once the project switcher commits a clean or explicitly discarded choice. */
export function projectChoice(handoff: ReviewHandoff | null, choose: (id: string) => void) {
  return (id: string) => {
    handoff?.retire()
    choose(id)
  }
}

type Owner = { root: HTMLElement; connection: object; project: object }
type Ticket = Owner & { revision: object }

/** The owner's live DOM and connection/project are checked again even without a React commit. */
export function createHandoffAuthority(current: () => Owner | null) {
  const listeners = new Set<() => void>()
  let revision = {}
  let active = false
  return {
    start() {
      active = true
      revision = {}
      return () => {
        active = false
        revision = {}
      }
    },
    invalidate() {
      revision = {}
      for (const listener of Array.from(listeners)) {
        try {
          listener()
        } catch {}
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    capture(): Ticket | null {
      const lease = revision
      const owner = active ? current() : null
      return owner && active && revision === lease ? { ...owner, revision: lease } : null
    },
    permits(ticket: Ticket) {
      const owner = active && revision === ticket.revision ? current() : null
      return (
        active &&
        revision === ticket.revision &&
        owner !== null &&
        owner.root === ticket.root &&
        owner.connection === ticket.connection &&
        owner.project === ticket.project
      )
    },
  }
}
export type ReviewHandoff = ReturnType<typeof createReviewHandoff>
export type HandoffTicket = Ticket
