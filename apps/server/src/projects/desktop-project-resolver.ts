import { win32, posix } from 'node:path'
import { resolveProjectPath } from './paths.ts'
import type { OwnedProjectResolver } from './desktop-control-server.ts'
import type { AuthorityProject } from './desktop-control-wire.ts'

type RegistryRow = AuthorityProject & { pathKey: string; inspectionOk: boolean }
type ResolveResult = { path: string; pathKey: string }

export function nativeOwnedProjectResolver(options: {
  platform?: NodeJS.Platform
  // Authority and watch live in the owned server's single committed storage turn.
  lookupByKey(pathKey: string): RegistryRow | undefined
  watch(projectId: string, changed: () => void): () => void
  // Test seam. The actual path normalization does not assert operating-system identity.
  canonicalize?(folder: string): Promise<ResolveResult | undefined>
}): OwnedProjectResolver {
  const platform = options.platform ?? process.platform
  const paths = platform === 'win32' ? win32 : posix
  const canonicalize =
    options.canonicalize ??
    (async (input: string) => {
      const folder = await resolveProjectPath(input, { platform })
      return folder.ok ? folder : undefined
    })
  const localAbsolute = (path: string): boolean =>
    platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(path) : path.startsWith('/')
  return async (nativeFolder, revoked) => {
    if (!localAbsolute(nativeFolder)) return undefined
    const resolved = await canonicalize(nativeFolder)
    if (
      !resolved ||
      !localAbsolute(resolved.path) ||
      resolved.path === paths.parse(resolved.path).root
    ) {
      return undefined
    }
    // No await between the authoritative lookup and setting the watcher.
    const row = options.lookupByKey(resolved.pathKey)
    if (
      !row?.inspectionOk ||
      row.pathKey !== resolved.pathKey ||
      row.canonicalRoot !== resolved.path
    )
      return undefined
    const unsubscribe = options.watch(row.id, revoked)
    return {
      project: { id: row.id, name: row.name, canonicalRoot: row.canonicalRoot },
      unsubscribe,
    }
  }
}
