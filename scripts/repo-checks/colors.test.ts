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
const lines = (text: string, path = tsx) => checkColors([{ path, text }]).map((v) => v.line)
test('does not let a JSX apostrophe hide a later color', () =>
  expect(lines("const a = <p>Can't connect</p>\nconst s = { color: '#fff' }")).toEqual([2]))
test('does not join JSX apostrophes across lines', () =>
  expect(lines("<p>Can't connect</p>\r\n// #fff\r\n<p>Don't retry</p>")).toEqual([]))
test('ignores hex-like URL fragments', () =>
  expect(lines("'https://example.com/docs#feed'\n'https://example.com/commit#deadbeef'")).toEqual(
    [],
  ))
test('ignores names that only end like a color function', () =>
  expect(lines("'my-rgb(1, 2, 3)'")).toEqual([]))
test('reports standalone colors', () => expect(lines("'#fff'\n'rgb(1, 2, 3)'")).toEqual([1, 2]))
test('skips CSS comments', () => expect(lines('/* was #fff */', css)).toEqual([]))
test('keeps line numbers after a multiline CSS comment', () =>
  expect(lines('/* was\n#fff\n*/\na { color: #000; }', css)).toEqual([4]))
test('does not treat a comment marker in a CSS string as a comment', () =>
  expect(lines('a::after { content: "/*"; }\nb { color: #000; }', css)).toEqual([2]))
test('checks the workbench package', () =>
  expect(lines("'#fff'", 'packages/workbench/src/Dock.tsx')).toEqual([1]))
