import type { BraskitBridge } from '@braskit/contracts'
import type { ClientStorage } from '@braskit/workbench'

/** Client state of the desktop app: the main process keeps it in files. */
export function createBridgeStorage(bridge: BraskitBridge): ClientStorage {
  return {
    get: (key) => bridge.storage.get(key),
    set: (key, value) => bridge.storage.set(key, value),
  }
}
