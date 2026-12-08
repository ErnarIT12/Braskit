import type { MenuItemConstructorOptions } from 'electron'
import { expect, test } from 'vitest'
import { buildMenuTemplate } from './menu.ts'

const roles = (items: MenuItemConstructorOptions[] | null) => items?.map((item) => item.role)
const view = {
  label: 'View',
  submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }],
}

test('keeps the application, edit and window menus on macOS', () => {
  const menu = buildMenuTemplate('darwin', { dev: false })
  expect(roles(menu)).toEqual(['appMenu', 'editMenu', 'windowMenu'])
})

test('adds the view menu on macOS only in development', () => {
  const menu = buildMenuTemplate('darwin', { dev: true })
  expect(roles(menu)).toEqual(['appMenu', 'editMenu', undefined, 'windowMenu'])
  expect(menu?.[2]).toEqual(view)
})

test.each(['win32', 'linux'] as const)('has no menu in production on %s', (platform) => {
  expect(buildMenuTemplate(platform, { dev: false })).toBeNull()
})

test.each(['win32', 'linux'] as const)('offers reload and devtools while developing %s', (p) => {
  expect(buildMenuTemplate(p, { dev: true })).toEqual([view])
})
