import type { TextFile, Violation } from './workspace.ts'

/** The interface text: locale files and the source of the packages that render it. */
const INTERFACE = [
  /^packages\/i18n\/src\/locales\/[^/]+\.json$/,
  /^apps\/(?:web|desktop)\/src\//,
  /^packages\/(?:workbench|ui)\/src\//,
  /^packages\/provider-[^/]+\/src\//,
]
const TEST_FILE = /\.test\.tsx?$/
/** The name as two words; identifiers such as claude_code have no whitespace to match. */
const NAME = /\bclaude\s+code\b/i
const ALLOW = 'branding-allow'

export function checkBranding(files: TextFile[]): Violation[] {
  const violations: Violation[] = []
  for (const { path, text } of files) {
    if (TEST_FILE.test(path) || !INTERFACE.some((glob) => glob.test(path))) continue
    for (const [index, line] of text.split('\n').entries())
      if (NAME.test(line) && !line.includes(ALLOW))
        violations.push({
          check: 'branding',
          file: path,
          line: index + 1,
          message:
            'the "Claude Code" name must not appear in the interface; use a neutral name instead',
        })
  }
  return violations
}
