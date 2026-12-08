import type { TextFile, Violation } from './workspace.ts'
const color =
  /(?<![\w/.-])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])|(?<![\w-])(?:rgba?|hsla?|oklch)\(/gi
const scriptTokens =
  /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|`(?:\\[\s\S]|[^`\\])*`/g
// Strings are matched too, so a "/*" inside one does not open a comment.
const cssTokens = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'/g
const blankComment = (token: string) =>
  token.startsWith('/*') ? token.replace(/[^\n]/g, ' ') : token
export function checkColors(files: TextFile[]): Violation[] {
  const violations: Violation[] = []
  for (const { path, text } of files) {
    if (
      !/^(?:apps\/web\/src|packages\/(?:ui|workbench))\//.test(path) ||
      path.endsWith('/tokens.css')
    )
      continue
    function inspect(fragment: string, offset: number) {
      for (const match of fragment.matchAll(color)) {
        const line = text.slice(0, offset + match.index).split('\n').length
        violations.push({
          check: 'colors',
          file: path,
          line,
          message: `hardcoded color "${match[0]}"; use a token from tokens.css`,
        })
      }
    }
    if (path.endsWith('.css')) inspect(text.replace(cssTokens, blankComment), 0)
    else if (/\.tsx?$/.test(path))
      for (const token of text.matchAll(scriptTokens)) {
        if (!token[0].startsWith('/')) inspect(token[0], token.index)
      }
  }
  return violations
}
