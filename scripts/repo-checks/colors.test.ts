import { expect, test } from 'vitest'
import { checkColors } from './colors.ts'
const css = 'apps/web/src/app.css',
  tsx = 'packages/ui/App.tsx'
test('reports the color and source line', () =>
  expect(checkColors([{ path: css, text: 'main {\ncolor: #fff; }' }])).toEqual([
    {
      check: 'colors',
      file: css,
      line: 2,
      message: 'hardcoded color "#fff"; use a token from tokens.css',
    },
  ]))
test('finds functions in JSX strings', () =>
  expect(checkColors([{ path: tsx, text: '<Span color="rgb(1,2,3)" />' }])).toHaveLength(1))
test('accepts variables and token definitions', () =>
  expect(
    checkColors([
      { path: css, text: 'color:var(--fg)' },
      { path: 'packages/ui/tokens.css', text: '--fg:#fff' },
    ]),
  ).toEqual([]))
test('skips anchors and code comments', () =>
  expect(checkColors([{ path: tsx, text: '// "#abc"\n<a href="#section" />' }])).toEqual([]))
test('skips server code', () =>
  expect(checkColors([{ path: 'apps/server/src/app.ts', text: "const a='#abc'" }])).toEqual([]))
