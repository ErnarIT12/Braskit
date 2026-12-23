import type { Language } from '@braskit/i18n'
import type { OwnedProjectScope } from '@braskit/server/desktop-project-control'
import type { RequestResult, WorkbenchSender } from './terminal-ownership.ts'

type DirectoryPin = Readonly<{
  canonicalRoot: string
  valid(): boolean
  close(): void
}>
export type TerminalIntentLease = Readonly<{
  project: OwnedProjectScope['project']
  revision: object
  pin: DirectoryPin
  signal: AbortSignal
  valid(): boolean
  watch(invalidated: () => void): () => void
}>
type Confirmed =
  | { result: 'opened'; disposed: Promise<void> }
  | { result: Exclude<RequestResult, 'opened'> }

export type NativeTerminalIntent = Readonly<{
  request(sender: WorkbenchSender, language?: Language): Promise<RequestResult>
}>
type VerifiedDesktop = Readonly<{
  trustedWorkbenchUrl: string
  currentWorkbench(): WorkbenchSender | undefined
  // Notify after the owner's live identity changes. Focus transfer alone is not revocation.
  // Setup is atomic: if it throws, it must leave no subscription behind.
  watchWorkbench(changed: () => void): () => void
  pickFolder(
    owner: WorkbenchSender,
    signal?: AbortSignal,
    language?: Language,
  ): Promise<string | undefined>
  acquireNativeFolder(
    folder: string,
    invalidated: () => void,
  ): Promise<OwnedProjectScope | undefined>
  // Runtime must supply actual OS handle/identity. It cannot be inferred from the registry path.
  pinNativeDirectory(folder: string, invalidated: () => void): Promise<DirectoryPin | undefined>
  // Performs the native confirmation then opens only while this same lease is still valid.
  // A successful open retains ownership until its native worker has acknowledged teardown.
  confirmAndOpen(
    owner: WorkbenchSender,
    lease: TerminalIntentLease,
    language?: Language,
  ): Promise<Confirmed>
}>

function sameOwner(a: WorkbenchSender, b: WorkbenchSender | undefined, url: string): boolean {
  return (
    !!b &&
    a.contents === b.contents &&
    a.frame === b.frame &&
    b.frame === b.mainFrame &&
    a.documentEpoch === b.documentEpoch &&
    a.url === url &&
    b.url === url
  )
}

export function displayNativeFolder(path: string): string {
  // Use an unambiguous visible representation rather than letting display controls alter the
  // confirmation. This text is shown only; the raw pinned folder never comes from this string.
  return Array.from(path, (c) =>
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}⟦⟧]/u.test(c)
      ? '⟦U+' + (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0') + '⟧'
      : c,
  ).join('')
}

export function createNativeTerminalIntent(
  runtime: VerifiedDesktop | undefined,
): NativeTerminalIntent | undefined {
  if (!runtime) return undefined
  let current = false
  let quarantined = false
  return {
    async request(sender, language) {
      if (current) return 'busy'
      if (quarantined || !sender.focused || sender.frame !== sender.mainFrame) return 'unavailable'
      const owner = Object.freeze({ ...sender })
      const fresh = (requiresFocus = true) => {
        try {
          const live = runtime.currentWorkbench()
          return (
            sameOwner(owner, live, runtime.trustedWorkbenchUrl) &&
            (!requiresFocus || live?.focused === true)
          )
        } catch {
          return false
        }
      }
      if (!fresh()) return 'unavailable'
      current = true
      let scope: OwnedProjectScope | undefined
      let pin: DirectoryPin | undefined
      let stopWatchingOwner: (() => void) | undefined
      let invalidated = false
      let handedOff = false
      let retired = false
      const observers = new Set<() => void>()
      const ownerSignal = new AbortController()
      function invalidate() {
        if (invalidated) return
        invalidated = true
        ownerSignal.abort()
        for (const notify of observers) {
          try {
            notify()
          } catch {
            quarantined = true
          }
        }
        observers.clear()
      }
      function retire() {
        if (retired) return
        retired = true
        invalidate()
        try {
          stopWatchingOwner?.()
        } catch {
          quarantined = true
        }
        try {
          pin?.close()
        } catch {
          quarantined = true
        }
        try {
          scope?.release()
        } catch {
          quarantined = true
        }
        current = false
      }
      function valid(): boolean {
        if (invalidated || quarantined) return false
        if (!fresh(false)) {
          invalidate()
          return false
        }
        try {
          return !!scope?.valid() && !!pin?.valid()
        } catch {
          return false
        }
      }
      try {
        stopWatchingOwner = runtime.watchWorkbench(() => {
          if (!fresh(false)) invalidate()
        })
        if (invalidated || !fresh()) return 'unavailable'
        const chosen = await runtime.pickFolder(owner, ownerSignal.signal, language)
        if (invalidated || !fresh()) return 'unavailable'
        if (!chosen) return 'declined'
        scope = await runtime.acquireNativeFolder(chosen, invalidate)
        if (invalidated || !scope?.valid() || !fresh()) return 'unavailable'
        pin = await runtime.pinNativeDirectory(scope.project.canonicalRoot, invalidate)
        if (!pin || pin.canonicalRoot !== scope.project.canonicalRoot || !valid() || !fresh()) {
          return 'unavailable'
        }
        const lease: TerminalIntentLease = Object.freeze({
          project: scope.project,
          revision: scope.revision,
          pin,
          valid,
          signal: ownerSignal.signal,
          watch(f) {
            if (!valid()) {
              f()
              return () => {}
            }
            observers.add(f)
            return () => {
              observers.delete(f)
            }
          },
        })
        const answer = await runtime.confirmAndOpen(owner, lease, language)
        if (answer.result !== 'opened') return valid() ? answer.result : 'unavailable'
        handedOff = true
        // A stale promise cannot imply "opened"; still wait for the worker's real cleanup.
        void answer.disposed.then(retire, () => {
          quarantined = true
          retire()
        })
        if (!valid()) {
          invalidate()
          return 'unavailable'
        }
        return 'opened'
      } catch {
        return 'unavailable'
      } finally {
        if (!handedOff) retire()
      }
    },
  }
}
