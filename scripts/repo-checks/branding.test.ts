import { expect, test } from 'vitest'
import { checkBranding } from './branding.ts'

const locale = 'packages/i18n/src/locales/en.json'
const provider = 'packages/provider-example/src/index.ts'
const message =
  'the "Claude Code" name must not appear in the interface; use a neutral name instead'
const lines = (text: string, path = provider) => checkBranding([{ path, text }]).map((v) => v.line)

test('reports a locale that names Claude Code', () =>
  expect(checkBranding([{ path: locale, text: '{\n  "open": "Open in Claude Code"\n}' }])).toEqual([
    { check: 'branding', file: locale, line: 2, message },
  ]))

test('reports a provider package message', () =>
  expect(
    checkBranding([{ path: provider, text: "throw new Error('Claude Code is not installed')" }]),
  ).toEqual([{ check: 'branding', file: provider, line: 1, message }]))

test.each([
  ['apps/web/src/App.tsx'],
  ['apps/desktop/src/main.ts'],
  ['packages/workbench/src/Dock.tsx'],
  ['packages/ui/src/Button.tsx'],
  ['packages/provider-other/src/index.ts'],
])('reports a violation in %s', (path) => expect(lines('Claude Code', path)).toEqual([1]))

test('reports any letter case and two words of whitespace', () =>
  expect(lines('CLAUDE  code\nclaude\tcode')).toEqual([1, 2]))

test.each(['claude_code', 'CLAUDE_CODE_ENTRYPOINT', 'ClaudeCode'])(
  'accepts the identifier %s',
  (text) => expect(lines(text)).toEqual([]),
)

test.each(['app.test.ts', 'app.test.tsx'])('accepts the test file %s', (name) =>
  expect(lines('Claude Code', `apps/web/src/${name}`)).toEqual([]),
)

test('accepts a line with the allow marker', () =>
  expect(lines('Claude Code is allowed here branding-allow')).toEqual([]))

test('reports the line after an allowed one', () =>
  expect(lines('Claude Code stays branding-allow\nClaude Code goes')).toEqual([2]))

test.each([
  'apps/server/src/app.ts',
  'packages/contracts/src/index.ts',
  'packages/i18n/src/en.json',
  'README.md',
])('accepts %s outside the interface folders', (path) =>
  expect(lines('Claude Code', path)).toEqual([]),
)
