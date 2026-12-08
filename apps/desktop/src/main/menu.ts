import type { MenuItemConstructorOptions } from 'electron'

const VIEW_MENU: MenuItemConstructorOptions = {
  label: 'View',
  submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }],
}

/** Null removes the menu, together with the shortcuts of Electron's default one. */
export function buildMenuTemplate(
  platform: NodeJS.Platform,
  options: { dev: boolean },
): MenuItemConstructorOptions[] | null {
  // macOS needs a menu for quitting, clipboard shortcuts and window management.
  if (platform === 'darwin') {
    const view = options.dev ? [VIEW_MENU] : []
    return [{ role: 'appMenu' }, { role: 'editMenu' }, ...view, { role: 'windowMenu' }]
  }
  return options.dev ? [VIEW_MENU] : null
}
