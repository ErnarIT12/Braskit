import type { Endpoint } from './protocol.ts'
import type { StorageRead } from './client-storage.ts'
import type { GitHubBridge } from './github.ts'
export const BRIDGE_VERSION = 1
export interface BraskitBridge {
  version: typeof BRIDGE_VERSION
  platform: 'windows' | 'mac' | 'linux'
  connection(options?: { refresh?: boolean }): Promise<Endpoint>
  storage: {
    get(key: string): Promise<StorageRead>
    set(key: string, value: unknown): Promise<void>
  }
  dialog: { pickFolder(): Promise<string | null> }
  terminal?: {
    request(language: 'en' | 'ru'): Promise<'opened' | 'declined' | 'unavailable' | 'busy'>
  }
  github?: GitHubBridge
}
