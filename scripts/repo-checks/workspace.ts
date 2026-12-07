import { execFileSync } from 'node:child_process'
import { globSync, existsSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
export type Violation = { check: string; file: string; line?: number; message: string }
export type WorkspacePackage = {
  name: string
  dir: string
  dependencies: string[]
  hasNodeTypes: boolean
}
export type TextFile = { path: string; text: string }
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function parseManifest(path: string, text: string): WorkspacePackage {
  let manifest: unknown
  try {
    manifest = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error('Invalid JSON in ' + path + ': ' + reason, { cause: error })
  }
  if (!record(manifest) || typeof manifest.name !== 'string')
    throw new Error('Invalid workspace manifest: ' + path)
  const deps = new Set<string>()
  for (const field of ['dependencies', 'devDependencies']) {
    const group = manifest[field]
    if (group === undefined) continue
    if (!record(group)) throw new Error('Invalid ' + field + ' in ' + path)
    for (const name of Object.keys(group)) deps.add(name)
  }
  return {
    name: manifest.name,
    dir: posix.dirname(path.replaceAll('\\', '/')),
    dependencies: [...deps].filter((name) => name.startsWith('@braskit/')),
    hasNodeTypes: deps.has('@types/node'),
  }
}
export function loadWorkspacePackages(root: string): WorkspacePackage[] {
  return globSync(
    [
      'packages/*/package.json',
      'apps/*/package.json',
      'scripts/package.json',
      'tests/e2e/package.json',
    ],
    { cwd: root },
  )
    .sort()
    .map((path) => parseManifest(path, readFileSync(join(root, path), 'utf8')))
}
export function loadTrackedTextFiles(root: string): TextFile[] {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--deduplicate'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(
      (path) =>
        /\.(?:md|tsx?|m?js|json|ya?ml|css|html)$/.test(path) && existsSync(join(root, path)),
    )
    .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }))
}
