import {
  decodeProjectControlRequest,
  decodeProjectControlResponse,
  projectControlLink,
} from './desktop-control-wire.ts'
import type { AuthorityProject, ProjectControlPipes } from './desktop-control-wire.ts'

export type OwnedProjectScope = Readonly<{
  project: AuthorityProject
  revision: object
  valid(): boolean
  release(): void
}>

export type OwnedDesktopProjects = Readonly<{
  ready(): boolean
  acquireNativeFolder(folder: string, revoked: () => void): Promise<OwnedProjectScope | undefined>
  close(): void
}>

// This client is held by the Desktop's actual started server process object, never by
// a renderer or by a generic/foreign ServerManager endpoint.
export function createOwnedDesktopProjects(
  pipes: ProjectControlPipes,
  deadlineMs = 3000,
): OwnedDesktopProjects {
  const wire = projectControlLink(pipes)
  let ready = false
  let closed = false
  let next = 0
  let current:
    | {
        seq: number
        finish(scope: OwnedProjectScope | undefined): void
        revoked(): void
        timer: ReturnType<typeof setTimeout>
        acquired: boolean
        invalidated: boolean
      }
    | undefined
  const handshake = setTimeout(() => wire.close(), deadlineMs)
  function forget(revoke: boolean) {
    const ended = current
    current = undefined
    if (!ended) return
    ended.invalidated = true
    clearTimeout(ended.timer)
    ended.finish(undefined)
    if (revoke && ended.acquired) {
      try {
        ended.revoked()
      } catch {
        wire.close()
      }
    }
  }
  wire.start(
    (value) => {
      const reply = decodeProjectControlResponse(value)
      if (!reply) {
        wire.close()
        return
      }
      if (reply.kind === 'hello') {
        if (ready) {
          wire.close()
          return
        }
        clearTimeout(handshake)
        ready = true
        return
      }
      if (!ready) {
        wire.close()
        return
      }
      const active = current
      if (!active || active.seq !== reply.seq) {
        // A closed/released scope may leave an already framed response behind.
        if (reply.seq > next) wire.close()
        return
      }
      if (reply.kind === 'revoked') {
        forget(true)
        return
      }
      if (reply.kind === 'unavailable') {
        forget(true)
        return
      }
      if (active.acquired) {
        wire.close()
        return
      }
      active.acquired = true
      clearTimeout(active.timer)
      const revision = Object.freeze({})
      active.finish(
        Object.freeze({
          project: Object.freeze(reply.project),
          revision,
          valid: () => !closed && !active.invalidated && current === active,
          release() {
            if (current !== active) return
            forget(false)
            wire.send({ kind: 'release', seq: active.seq })
          },
        }),
      )
    },
    () => {
      closed = true
      ready = false
      clearTimeout(handshake)
      forget(true)
    },
  )
  return {
    ready: () => ready && !closed,
    acquireNativeFolder(folder, revoked) {
      if (!ready || closed || current || next === Number.MAX_SAFE_INTEGER)
        return Promise.resolve(undefined)
      const seq = ++next
      const request = decodeProjectControlRequest({
        kind: 'select-folder',
        seq,
        nativeFolder: folder,
      })
      if (!request) return Promise.resolve(undefined)
      return new Promise<OwnedProjectScope | undefined>((finish) => {
        const timer = setTimeout(() => wire.close(), deadlineMs)
        current = { seq, finish, revoked, timer, acquired: false, invalidated: false }
        if (!wire.send(request)) forget(true)
      }).then((scope) => (scope?.valid() ? scope : undefined))
    },
    close: wire.close,
  }
}
