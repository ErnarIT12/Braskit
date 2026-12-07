import type { TextFile, Violation } from './workspace.ts'
export const MAX_LINES = 500
export function checkFileLength(files: TextFile[], allowlist: Record<string, number>): Violation[] {
  const violations: Violation[] = []
  const missing = new Set(Object.keys(allowlist))
  for (const { path, text } of files) {
    missing.delete(path)
    const limited = /\.(?:tsx?|css)$/.test(path) && !/\.test\.tsx?$/.test(path)
    const count = text === '' ? 0 : text.replace(/\n$/, '').split('\n').length
    const allowance = allowlist[path]
    let message: string
    if (!limited) {
      if (allowance === undefined) continue
      message = 'not subject to the length limit; remove it from file-length-allowlist.json'
    } else if (count > MAX_LINES && count > (allowance ?? MAX_LINES))
      message = count + ' lines; limit is 500'
    else if (count <= MAX_LINES && allowance !== undefined)
      message = 'within the limit now; remove it from file-length-allowlist.json'
    else continue
    violations.push({ file: path, check: 'file-length', message })
  }
  for (const file of missing)
    violations.push({
      file,
      check: 'file-length',
      message: 'file no longer exists; remove it from file-length-allowlist.json',
    })
  return violations
}
