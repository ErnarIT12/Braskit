import { posix } from 'node:path'
import type { TextFile, Violation } from './workspace.ts'
const fenceOpening = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/
const fenceClosing = /^ {0,3}(`{3,}|~{3,})\s*$/
const inlineCode = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g
export function checkLinks(files: TextFile[], exists: (path: string) => boolean): Violation[] {
  const violations: Violation[] = []
  for (const { path, text } of files) {
    if (!path.endsWith('.md')) continue
    let fence: string | undefined
    for (const [index, line] of text.split('\n').entries()) {
      if (fence) {
        if (fenceClosing.exec(line)?.[1]?.startsWith(fence)) fence = undefined
        continue
      }
      fence = fenceOpening.exec(line)?.[1]
      if (fence) continue
      for (const match of line
        .replace(inlineCode, ' ')
        .matchAll(/\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g)) {
        const target = match[1] ?? match[2] ?? ''
        const [relative] = target.split(/[?#]/, 1)
        if (!relative || /^(?:https?:|mailto:)/i.test(relative)) continue
        const resolved = posix.join(posix.dirname(path), relative)
        if (resolved === '..' || resolved.startsWith('../') || !exists(resolved))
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
