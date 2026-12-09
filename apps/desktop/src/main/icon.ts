export type WindowIconSources = { ico: string; png: string }

/**
 * Windows takes the multi-size .ico, whose light tile stays crisp on the dark taskbar. Every other
 * platform takes the .png of the same artwork. The sources are resolved by the build, so the path
 * is the one that works in development and in a built app alike.
 */
export function windowIcon(platform: NodeJS.Platform, sources: WindowIconSources): string {
  return platform === 'win32' ? sources.ico : sources.png
}
