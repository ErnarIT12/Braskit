import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

type Rgb = readonly [number, number, number]

// Relative luminance and contrast ratio as WCAG defines them.
function luminance([red, green, blue]: Rgb): number {
  const linear = (channel: number) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

function contrast(first: Rgb, second: Rgb): number {
  const one = luminance(first)
  const other = luminance(second)
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
}

// Rules inside at-rules such as @media apply only conditionally, so they are not part of a theme.
function topLevelRules(css: string): { selector: string; body: string }[] {
  const rules: { selector: string; body: string }[] = []
  let depth = 0
  let start = 0
  let selector = ''
  for (let index = 0; index < css.length; index++) {
    if (css[index] === '{') {
      if (depth++ > 0) continue
      selector = css.slice(start, index)
      start = index + 1
    } else if (css[index] === '}') {
      if (--depth > 0) continue
      rules.push({ selector, body: css.slice(start, index) })
      start = index + 1
    } else if (css[index] === ';' && depth === 0) start = index + 1
  }
  return rules
}

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8')
const rules = topLevelRules(css.replace(/\/\*[\s\S]*?\*\//g, ''))

function readTheme(theme: string): Map<string, string> {
  const attribute = new RegExp(`\\[data-theme=(["']?)${theme}\\1\\]`)
  const colors = new Map<string, string>()
  for (const { selector, body } of rules) {
    if (!attribute.test(selector)) continue
    for (const [, name = '', value = ''] of body.matchAll(/--bk-color-([a-z-]+):\s*([^;]+)/g))
      colors.set(name, value.trim())
  }
  return colors
}

function rgb(theme: Map<string, string>, name: string): Rgb {
  const value = theme.get(name) ?? ''
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/.exec(value)
  if (!match) throw new Error(`--bk-color-${name} must be a six-digit hex color, got "${value}"`)
  const channel = (index: number) => Number.parseInt(match[index] ?? '', 16)
  return [channel(1), channel(2), channel(3)]
}

const TOKENS = [
  'accent',
  'accent-fg',
  'annotation-outline',
  'annotation-ink',
  'bg',
  'border',
  'border-strong',
  'error',
  'focus',
  'fg',
  'muted',
  'ok',
  'surface',
  'surface-raised',
  'warn',
]

// Text needs 4.5:1; status marks, outlines and control borders need 3:1.
const PAIRS: [foreground: string, background: string, minimum: number][] = [
  ['annotation-ink', 'annotation-outline', 4.5],
  ['fg', 'bg', 4.5],
  ['fg', 'surface', 4.5],
  ['muted', 'bg', 4.5],
  ['muted', 'surface', 4.5],
  ['accent-fg', 'accent', 4.5],
  ['ok', 'bg', 3],
  ['warn', 'bg', 3],
  ['error', 'bg', 3],
  ['focus', 'bg', 3],
  ['border-strong', 'bg', 3],
  // Text the components put on highlighted rows and on filled danger buttons.
  ['fg', 'surface-raised', 4.5],
  ['muted', 'surface-raised', 4.5],
  ['bg', 'error', 4.5],
  // Focus marks and control borders on panels, popovers and hovered controls.
  ['focus', 'surface', 3],
  ['focus', 'surface-raised', 3],
  ['border-strong', 'surface', 3],
  ['border-strong', 'surface-raised', 3],
]

test('measures black on white as 21 to 1', () => {
  expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 10)
  expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 10)
})

describe.each(['dark', 'light'])('%s theme', (name) => {
  const theme = readTheme(name)

  test('defines every color token as a six-digit hex color', () => {
    expect([...theme.keys()].sort()).toEqual([...TOKENS].sort())
    for (const token of TOKENS) expect(() => rgb(theme, token)).not.toThrow()
  })

  test.each(PAIRS)('%s on %s reaches %s:1', (foreground, background, minimum) => {
    expect(contrast(rgb(theme, foreground), rgb(theme, background))).toBeGreaterThanOrEqual(minimum)
  })
})

test('annotation export ink and outline remain identical across themes', () => {
  for (const token of ['annotation-outline', 'annotation-ink'])
    expect(readTheme('dark').get(token)).toBe(readTheme('light').get(token))
})
