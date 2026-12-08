import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { SERVER_INFO_FILE, parseServerInfo, type ServerInfo } from '@braskit/contracts'
export async function writeServerInfo(home: string, info: ServerInfo): Promise<void> {
  const file = join(home, SERVER_INFO_FILE),
    tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, JSON.stringify(info), { mode: 0o600, flag: 'wx' })
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, file)
        return
      } catch (error) {
        if (
          process.platform !== 'win32' ||
          attempt >= 5 ||
          !(
            error instanceof Error &&
            'code' in error &&
            ['EACCES', 'EPERM', 'EBUSY'].includes(String(error.code))
          )
        )
          throw error
        await delay(20 * (attempt + 1))
      }
    }
  } finally {
    await rm(tmp, { force: true })
  }
}
export async function removeServerInfo(home: string, instanceId: string): Promise<void> {
  const file = join(home, SERVER_INFO_FILE)
  try {
    if (parseServerInfo(await readFile(file, 'utf8'))?.instanceId === instanceId)
      await rm(file, { force: true })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
}
