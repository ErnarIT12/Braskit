import type { Readable, Writable } from 'node:stream'
import type { OwnedDesktopProjects } from '@braskit/server/desktop-project-control'

type Pipes = Readonly<{ input: Readable; output: Writable }>

// This optional control adapter may fail without failing the ordinary owned server. Listen
// before the ready line so a dead/errored inherited handle cannot strand server startup.
export function protectOwnedProjectStartup(
  { input, output }: Pipes,
  create: (pipes: Pipes) => OwnedDesktopProjects,
) {
  let failed = false
  let activated = false
  let authority: OwnedDesktopProjects | undefined
  function close() {
    if (failed) return
    failed = true
    const held = authority
    authority = undefined
    try {
      held?.close()
    } catch {
      /* Still close both inherited handles. */
    }
    try {
      input.destroy()
    } catch {
      /* The independent write handle is still closed. */
    }
    try {
      output.destroy()
    } catch {
      /* The caller's ordinary process remains owned. */
    }
  }
  function healthy() {
    return (
      !failed &&
      !input.destroyed &&
      !input.readableEnded &&
      !output.destroyed &&
      !output.writableEnded &&
      !output.writableFinished
    )
  }
  try {
    input.on('error', close)
    input.once('end', close)
    input.once('close', close)
    output.on('error', close)
    output.once('finish', close)
    output.once('close', close)
    if (!healthy()) close()
  } catch {
    close()
  }
  return {
    activate() {
      if (activated) return healthy() ? authority : undefined
      activated = true
      if (!healthy()) {
        close()
        return undefined
      }
      try {
        const created = create({ input, output })
        if (!healthy()) {
          try {
            created.close()
          } catch {
            /* No authority is handed out. */
          }
          close()
          return undefined
        }
        authority = created
        return created
      } catch {
        close()
        return undefined
      }
    },
    close,
  }
}
