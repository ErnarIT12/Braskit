import type { TextFile, Violation } from './workspace.ts'

const LOCALE_FILE = /^packages\/i18n\/src\/locales\/([^/]+)\.json$/
const REFERENCE = 'en'
const PLURAL_SUFFIX = /_(?:zero|one|two|few|many|other)$/
const PLACEHOLDER = /\{\{-?\s*([^\s,}]+)[^}]*\}\}/g

/** Flat keys such as "common.save" mapped to their texts. */
type Entries = Map<string, string>
type Locale = { name: string; path: string; entries: Entries }

function flatten(value: unknown, key: string, entries: Entries): Entries {
  if (typeof value === 'object' && value !== null) {
    for (const [name, child] of Object.entries(value))
      flatten(child, key ? `${key}.${name}` : name, entries)
  } else entries.set(key, String(value))
  return entries
}

/** The placeholders of every key, with the plural forms of a key taken together. */
function placeholders(entries: Entries): Map<string, Set<string>> {
  const keys = new Map<string, Set<string>>()
  for (const [key, text] of entries) {
    const base = key.replace(PLURAL_SUFFIX, '')
    const names = keys.get(base) ?? new Set<string>()
    for (const [, name = ''] of text.matchAll(PLACEHOLDER)) names.add(name)
    keys.set(base, names)
  }
  return keys
}

const list = (names: Set<string>) =>
  [...names]
    .sort()
    .map((name) => `{{${name}}}`)
    .join(', ') || 'none'

const pluralKeys = (entries: Entries) =>
  [...entries.keys()]
    .filter((key) => PLURAL_SUFFIX.test(key))
    .map((key) => key.replace(PLURAL_SUFFIX, ''))

/** The forms a language needs: English has one and other, Russian also few and many. */
function missingForms(locale: Locale, keys: Iterable<string>): string[] {
  const { pluralCategories } = new Intl.PluralRules(locale.name).resolvedOptions()
  return [...keys].flatMap((key) =>
    pluralCategories
      .filter((category) => !locale.entries.has(`${key}_${category}`))
      .map((category) => `plural form "${key}_${category}" is missing`),
  )
}

function compare(reference: Entries, locale: Locale): string[] {
  const messages: string[] = []
  const expected = placeholders(reference)
  const actual = placeholders(locale.entries)
  for (const [key, names] of expected) {
    const found = actual.get(key)
    if (!found) messages.push(`key "${key}" from en.json is missing`)
    else if (list(found) !== list(names))
      messages.push(`placeholders of "${key}" are ${list(found)}; en.json has ${list(names)}`)
  }
  for (const key of actual.keys())
    if (!expected.has(key)) messages.push(`key "${key}" is not in en.json`)

  // A key that is missing altogether has been reported above.
  const plurals = new Set([...pluralKeys(reference), ...pluralKeys(locale.entries)])
  const present = [...plurals].filter((key) => actual.has(key))
  return [...messages, ...missingForms(locale, present)]
}

export function checkI18n(files: TextFile[]): Violation[] {
  const violations: Violation[] = []
  const report = (file: string, message: string) =>
    violations.push({ check: 'i18n', file, message })
  const locales: Locale[] = []
  for (const { path, text } of files) {
    const name = LOCALE_FILE.exec(path)?.[1]
    if (!name) continue
    try {
      locales.push({ name, path, entries: flatten(JSON.parse(text), '', new Map()) })
    } catch {
      report(path, 'not valid JSON')
    }
  }
  const reference = locales.find((locale) => locale.name === REFERENCE)
  if (!reference) {
    // An English locale that could not be read has already been reported.
    if (!files.some(({ path }) => LOCALE_FILE.exec(path)?.[1] === REFERENCE))
      for (const locale of locales) report(locale.path, 'en.json is missing')
    return violations
  }
  for (const locale of locales) {
    const messages =
      locale === reference
        ? missingForms(locale, new Set(pluralKeys(locale.entries)))
        : compare(reference.entries, locale)
    for (const message of messages) report(locale.path, message)
  }
  return violations
}
