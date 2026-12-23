import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadWorkspacePackages, loadTrackedTextFiles } from './workspace.ts'
import { checkBoundaries, RULES } from './boundaries.ts'
import { checkFileLength } from './file-length.ts'
import allowlist from './file-length-allowlist.json' with { type: 'json' }
import { checkColors } from './colors.ts'
import { checkBranding } from './branding.ts'
import { checkLanguage } from './language.ts'
import { checkLinks } from './links.ts'
import { checkTailwind } from './tailwind.ts'
import { checkI18n } from './i18n.ts'
import { privacyBlockReason } from './privacy.ts'
const root = resolve(import.meta.dirname, '../..')
const privacy = privacyBlockReason(root, process.env.BASE_SHA)
if (privacy !== null) {
  console.error(privacy)
  process.exitCode = 1
} else {
  const files = loadTrackedTextFiles(root)
  const violations = [
    ...checkBoundaries(loadWorkspacePackages(root), RULES),
    ...checkFileLength(files, allowlist),
    ...checkColors(files),
    ...checkBranding(files),
    ...checkTailwind(files),
    ...checkI18n(files),
    ...checkLanguage(files),
    ...checkLinks(files, (path) => existsSync(resolve(root, path))),
  ]
  if (violations.length) {
    for (const { file, line, check, message } of violations)
      console.error(`${file}:${line ?? 1} [${check}] ${message}`)
    process.exitCode = 1
  } else console.log('0 violations')
}
