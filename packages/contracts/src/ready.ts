import { z } from 'zod'

export const READY_LINE_PREFIX = 'BRASKIT_SERVER_READY '
export const ServerReady = z.object({
  token: z.string().min(32).max(256),
  pid: z.int().positive(),
  wsUrl: z.url({ protocol: /^ws$/ }),
  httpUrl: z.url({ protocol: /^http$/ }),
  port: z.int().min(1).max(65535),
  protocol: z.int().positive(),
})
export type ServerReady = z.infer<typeof ServerReady>
export function formatReadyLine(ready: ServerReady): string {
  return READY_LINE_PREFIX + JSON.stringify(ready)
}
export function parseReadyLine(line: string): ServerReady | null {
  if (!line.startsWith(READY_LINE_PREFIX)) return null
  try {
    const value: unknown = JSON.parse(line.slice(READY_LINE_PREFIX.length))
    return ServerReady.safeParse(value).data ?? null
  } catch {
    return null
  }
}
