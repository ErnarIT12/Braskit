import { z } from 'zod'
export const ClientStorageKey = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
export type StorageRead =
  | { kind: 'value'; value: unknown }
  | { kind: 'missing' }
  | { kind: 'corrupt' }
