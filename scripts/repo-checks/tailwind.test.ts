import { expect, test } from 'vitest'
import { checkTailwind } from './tailwind.ts'

const path = 'packages/ui/src/App.tsx'
const check = (text: string, file = path) => checkTailwind([{ path: file, text }])
const literal = (value: string) => `const a = ${JSON.stringify(value)}`

test.each([
  'p-[3px]',
  '-mt-[3px]',
  'text-[#fff]',
  'bg-[#fff]/50',
  'p-[3px]!',
  '[mask-type:alpha]',
  '[--x:1px]',
  'hover:[mask-type:alpha]',
  'data-[state=open]:p-[3px]',
  'w-[calc(100%-2rem)]',
  'bg-accent/[0.3]',
  'text-sm/[17px]',
  'bg-accent/(--op,0.3)',
  'w-[var(--x)]/[0.5]',
  'w-(--x,3px)',
  'text-(length:--x,13px)',
  '[--myVar:1px]',
])('reports %s', (utility) => expect(check(literal(`flex ${utility}`))).toHaveLength(1))

test.each([
  'p-2',
  'w-[var(--panel-width)]',
  'w-(--panel-width)',
  'data-[state=open]:opacity-100',
  'group-data-[collapsed=true]:hidden',
  'peer-data-[active]:text-fg',
  'aria-[selected=true]:bg-surface',
  'supports-[backdrop-filter]:bg-bg',
  'has-[input:focus]:ring-2',
  'not-[:first-child]:mt-2',
  '[&_svg]:size-4',
  '[&_[cmdk-group-heading]]:text-xs',
  'bg-accent/50',
  'bg-accent/(--op)',
  'w-(--x)',
  'text-(length:--x)',
  'w-[var(--x)]/[var(--y)]',
])('accepts %s', (utility) => expect(check(literal(utility))).toEqual([]))

test.each([
  '[::1]',
  'ws://[::1]:4000/ws',
  'http://127.0.0.1:5173',
  '[contenteditable]',
  "[data-theme='dark']",
  '[]',
  '[a-z]-[0-9]',
])('does not mistake %s for a class', (value) => expect(check(literal(value))).toEqual([]))

test('names the utility and its line', () =>
  expect(check("const a = 'p-2'\nconst b = 'hover:p-[3px]'")).toEqual([
    {
      check: 'tailwind',
      file: path,
      line: 2,
      message: 'arbitrary Tailwind value "hover:p-[3px]"; use a scale utility or var(--name)',
    },
  ]))

test('reads single quotes, JSX attributes and every line of a template', () => {
  const lines = (text: string) => check(text).map((violation) => violation.line)
  expect(lines("cn('p-[1px]')")).toEqual([1])
  expect(lines('<div className="p-[1px]" />')).toEqual([1])
  expect(lines('const a = `\n  p-2\n  m-[1px]\n`')).toEqual([3])
})

test('reads the static parts of a template and the strings inside it', () =>
  expect(
    check("const a = `p-[1px] ${open ? 'm-[2px]' : `w-[3px] ${x}`} h-[4px]`").map(
      (violation) => violation.message.split('"')[1],
    ),
  ).toEqual(['p-[1px]', 'm-[2px]', 'w-[3px]', 'h-[4px]']))

test('skips comments', () =>
  expect(check('// \'p-[3px]\'\n/* "p-[3px]"\n`p-[3px]` */')).toEqual([]))

test('is not misled by apostrophes in JSX text', () =>
  expect(check("<p>Can't <b className='p-[3px]'>x</b></p>")).toHaveLength(1))

test('is not misled by quotes inside a regular expression', () =>
  expect(check("const quote = /`/g\nconst a = 'p-[3px]'\nconst b = `p-2`")).toHaveLength(1))

test.each([
  "if (ok) { /'/; const a = 'p-[3px]' }",
  "switch (a) { case /'/.test(b) && 'p-[3px]': }",
  "throw /'/.test(a) ? 'p-[3px]' : b",
  "if (ok) a()\nelse /'/.test(b) && cn('p-[3px]')",
])('finds a regular expression where one can start: %s', (source) =>
  expect(check(source)).toHaveLength(1),
)

test.each([
  'apps/web/src/App.tsx',
  'packages/ui/src/lib/cn.ts',
  'packages/workbench/src/react/Dock.tsx',
])('checks %s', (file) => expect(check(literal('p-[3px]'), file)).toHaveLength(1))

test.each([
  'apps/server/src/cli.ts',
  'scripts/repo-checks/tailwind.test.ts',
  'packages/ui/src/styles/tokens.css',
])('ignores %s', (file) => expect(check(literal('p-[3px]'), file)).toEqual([]))
