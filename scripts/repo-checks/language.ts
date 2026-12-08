import type { TextFile, Violation } from './workspace.ts'
const CYRILLIC_ALLOWED = ['README.ru.md', 'packages/i18n/src/locales/ru.json']
export function checkLanguage(files: TextFile[]): Violation[] {
  const violations: Violation[] = []
  for (const { path, text } of files) {
    if (CYRILLIC_ALLOWED.includes(path)) continue
    for (const [index, line] of text.split('\n').entries()) {
      if (/\p{Script=Cyrillic}/u.test(line))
        violations.push({
          file: path,
          check: 'language',
          line: index + 1,
          message:
            'Cyrillic text in a public file; public texts are English (only README.ru.md and the Russian locale may be Russian)',
        })
    }
  }
  return violations
}
