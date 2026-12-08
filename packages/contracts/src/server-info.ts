import { z } from 'zod'
import { ServerReady } from './ready.ts'
export const SERVER_INFO_FILE = 'server.json'
export const ServerInfo = ServerReady.extend({
  version: z.literal(1),
  instanceId: z.string().min(1),
  serverVersion: z.string(),
  startedAt: z.iso.datetime(),
})
export type ServerInfo = z.infer<typeof ServerInfo>
export function parseServerInfo(text: string): ServerInfo | null {
  try {
    return ServerInfo.safeParse(JSON.parse(text)).data ?? null
  } catch {
    return null
  }
}
