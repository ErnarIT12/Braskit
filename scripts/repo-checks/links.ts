import { posix } from 'node:path'
import type { TextFile, Violation } from './workspace.ts'
export function checkLinks(files: TextFile[], exists: (path: string) => boolean): Violation[] {
  const violations: Violation[] = []
  for (const { path, text } of files) {
    if (!path.endsWith('.md')) continue
    for (const [index, line] of text.split('\n').entries()) {
      for (const match of line.matchAll(
        /\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g,
      )) {
        const target = match[1] ?? match[2] ?? ''
        const [relative] = target.split(/[?#]/, 1)
        if (!relative || /^(?:https?:|mailto:)/i.test(relative)) continue
        if (!exists(posix.join(posix.dirname(path), relative)))
          violations.push({
            file: path,
            line: index + 1,
            check: 'links',
            message: 'broken link: ' + target,
          })
      }
    }
  }
  return violations
}
