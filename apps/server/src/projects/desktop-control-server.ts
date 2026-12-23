import {
  decodeAuthorityProject,
  decodeProjectControlRequest,
  projectControlLink,
  projectControlVersion,
} from './desktop-control-wire.ts'
import type { AuthorityProject, ProjectControlPipes } from './desktop-control-wire.ts'

type Resolved = Readonly<{ project: AuthorityProject; unsubscribe(): void }>
export type OwnedProjectResolver = (
  nativeFolder: string,
  invalidated: () => void,
) => Promise<Resolved | undefined>

// Never register with the WebSocket RPC application. Only the owned desktop's passed pipes
// can call this project-registry adapter; the adapter never grants OS filesystem identity.
export function acceptOwnedProjectControl(
  pipes: ProjectControlPipes,
  resolve: OwnedProjectResolver,
): () => void {
  const wire = projectControlLink(pipes)
  let last = 0
  let stopped = false
  let selected: { seq: number; unsubscribe?: () => void } | undefined
  function forget() {
    const unwatch = selected?.unsubscribe
    selected = undefined
    try {
      unwatch?.()
    } catch {
      wire.close()
    }
  }
  function invalidate(seq: number) {
    if (selected?.seq !== seq) return
    forget()
    wire.send({ kind: 'revoked', seq })
  }

  wire.start(
    (value) => {
      const req = decodeProjectControlRequest(value)
      if (!req) {
        wire.close()
        return
      }
      if (req.kind === 'release') {
        if (req.seq <= last && selected?.seq !== req.seq) return
        if (selected?.seq !== req.seq) {
          wire.close()
          return
        }
        forget()
        return
      }
      if (selected || req.seq <= last) {
        wire.close()
        return
      }
      last = req.seq
      const seq = req.seq
      const request = { seq }
      selected = request
      void (async () => {
        try {
          const lease = await resolve(req.nativeFolder, () => invalidate(seq))
          if (stopped || selected !== request) {
            try {
              lease?.unsubscribe()
            } catch {
              wire.close()
            }
            return
          }
          if (!lease) {
            forget()
            wire.send({ kind: 'unavailable', seq })
            return
          }
          selected.unsubscribe = () => lease.unsubscribe()
          const project = decodeAuthorityProject(lease.project)
          if (!project) {
            wire.close()
            return
          }
          wire.send({ kind: 'scope', seq, project })
        } catch {
          if (!stopped && selected === request) {
            forget()
            wire.send({ kind: 'unavailable', seq })
          }
        }
      })()
    },
    () => {
      stopped = true
      forget()
    },
  )
  wire.send({ kind: 'hello', version: projectControlVersion })
  return wire.close
}
