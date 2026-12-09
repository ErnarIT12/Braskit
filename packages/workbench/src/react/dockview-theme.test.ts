import { expect, test } from 'vitest'
import css from './dockview-theme.css?raw'

test('the stylesheet starts from the dockview styles and defines the class the workbench uses', () => {
  expect(css.split('\n')[0]).toBe("@import 'dockview-react/dist/styles/dockview.css';")
  expect(css).toContain('.dockview-theme-braskit {')
})

test('every color of the theme comes from a design token', () => {
  const declarations = [...css.matchAll(/--dv-[\w-]*(?:color|background)[\w-]*:\s*([^;]+);/g)]
  expect(declarations.length).toBeGreaterThan(10)
  for (const [, value] of declarations)
    expect(value).toMatch(/^(var\(--bk-[\w-]+\)|transparent|color-mix\(.*var\(--bk-.*\))$/s)
})
