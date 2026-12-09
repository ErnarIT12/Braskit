import type { ClientSession } from '@braskit/client-core'
import type { BraskitBridge } from '@braskit/contracts'

declare module '@braskit/workbench' {
  interface CommandServices {
    session: ClientSession
    /** Present only in the desktop app. */
    bridge?: BraskitBridge
  }
}
