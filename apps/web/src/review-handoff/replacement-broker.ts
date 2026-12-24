import { validReplacementText } from './replacement-model.ts'

export type ReplacementTarget = {
  name: string
  oldText: string
  permits(): boolean
  /** Recheck permit immediately before consuming local authority and mutating the draft. */
  apply(permit: () => boolean): boolean
}

export type ReplacementOffer = {
  preview: Readonly<{ name: string; oldText: string; newText: string }>
  permits(): boolean
  confirm(): boolean
  cancel(): void
}

type Prepare = (replacement: string) => ReplacementTarget | null
function validName(name: string): boolean {
  return (
    name.length <= 256 &&
    name.trim().length > 0 &&
    name.isWellFormed() &&
    !/[\\/\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}]/u.test(
      name.replace(/ /g, ''),
    )
  )
}

/** A separate, one-use reverse grant. Only local target callbacks and epochs are registered. */
export function createLocalReplacementBroker(projectId: string, client: object) {
  const targets = new Map<symbol, Prepare>()
  const listeners = new Set<() => void>()
  let revision = {}
  let active = true
  function advance() {
    const next = {}
    revision = next
    // A callback may unsubscribe or install another listener; notify only this snapshot.
    const snapshot = Array.from(listeners)
    for (const listener of snapshot) listener()
    return next
  }
  function matches(project: string | null, session: object) {
    return active && project === projectId && session === client
  }
  function offer(
    project: string | null,
    session: object,
    replacement: string,
    sourcePermits: () => boolean,
  ): ReplacementOffer | null {
    if (!matches(project, session)) return null
    const lease = advance()
    if (
      revision !== lease ||
      !matches(project, session) ||
      targets.size !== 1 ||
      !validReplacementText(replacement)
    )
      return null
    const entry = targets.entries().next().value
    if (!entry) return null
    const [token, prepare] = entry
    function bound() {
      return (
        matches(project, session) &&
        revision === lease &&
        targets.size === 1 &&
        targets.get(token) === prepare
      )
    }
    let target: ReplacementTarget | null
    try {
      if (!bound() || !sourcePermits() || !bound()) return null
      target = prepare(replacement)
      if (
        !target ||
        !bound() ||
        !validName(target.name) ||
        !validReplacementText(target.oldText) ||
        target.oldText === replacement
      )
        return null
    } catch {
      return null
    }
    const chosen = target
    const preview = Object.freeze({
      name: chosen.name,
      oldText: chosen.oldText,
      newText: replacement,
    })
    let unused = true
    function authorized() {
      try {
        return bound() && sourcePermits() && bound() && chosen.permits() && bound()
      } catch {
        return false
      }
    }
    if (!authorized()) return null
    return {
      preview,
      permits: () => unused && authorized(),
      confirm() {
        if (!unused) return false
        unused = false
        let accepted = false
        let checked = false
        try {
          if (!authorized()) return false
          const result = chosen.apply(() => {
            const allowed = authorized()
            checked = allowed
            return allowed
          })
          accepted = result === true && checked
          return accepted
        } catch {
          return false
        } finally {
          if (accepted && targets.get(token) === prepare) {
            targets.delete(token)
            advance()
          } else if (revision === lease) {
            advance()
          }
        }
      },
      cancel() {
        if (!unused) return
        unused = false
        if (revision === lease) advance()
      },
    }
  }
  return {
    matches,
    offer,
    invalidate() {
      if (active) advance()
    },
    bind(project: string, session: object, prepare: Prepare) {
      if (!matches(project, session)) return () => {}
      const token = Symbol()
      targets.set(token, prepare)
      advance()
      return () => {
        if (targets.delete(token)) advance()
      }
    },
    subscribe(listener: () => void) {
      if (!active) return () => {}
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    retire() {
      if (!active) return
      active = false
      targets.clear()
      advance()
      listeners.clear()
    },
  }
}
