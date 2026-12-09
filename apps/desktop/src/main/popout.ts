import type { BrowserWindow, BrowserWindowConstructorOptions, Screen } from 'electron'
import { SECURE_WEB_PREFERENCES } from './window.ts'

// What Electron uses for a window whose size was not given.
const DEFAULT_WIDTH = 800
const DEFAULT_HEIGHT = 600

const FEATURE_NAMES = { left: 'x', top: 'y', width: 'width', height: 'height' } as const

type Rect = { x: number; y: number; width: number; height: number }
export type DisplayLike = { workArea: Rect }

// Larger than any display. A size beyond it is a mistake, not a wish.
const MAX_SIZE = 16384
// Plain decimals only: Number() would also read "1e9", "0x10" and " ".
const DECIMAL = /^[+-]?\d+(?:\.\d+)?$/

/**
 * Reads the geometry from the third argument of window.open(). Anything unusable is skipped, and
 * of a feature given twice the last usable one counts.
 */
export function parseWindowFeatures(features: string): Partial<Rect> {
  const rect: Partial<Rect> = {}
  for (const feature of features.split(',')) {
    const pair = feature.split('=')
    if (pair.length !== 2) continue
    const name = pair[0]!.trim().toLowerCase()
    const text = pair[1]!.trim()
    if (!Object.hasOwn(FEATURE_NAMES, name) || !DECIMAL.test(text)) continue
    const key = FEATURE_NAMES[name as keyof typeof FEATURE_NAMES]
    // "|| 0" turns the -0 of "-0" and "-0.4" into 0.
    const value = Math.round(Number(text)) || 0
    if (!Number.isFinite(value)) continue
    if ((key === 'width' || key === 'height') && (value <= 0 || value > MAX_SIZE)) continue
    rect[key] = value
  }
  return rect
}

function visibleArea(rect: Rect, { workArea }: DisplayLike): number {
  const width =
    Math.min(rect.x + rect.width, workArea.x + workArea.width) - Math.max(rect.x, workArea.x)
  const height =
    Math.min(rect.y + rect.height, workArea.y + workArea.height) - Math.max(rect.y, workArea.y)
  return Math.max(width, 0) * Math.max(height, 0)
}

/**
 * Keeps a window that is more than half visible where it is. Any other, such as one saved on a
 * monitor that has since been unplugged, is centred on the fallback display.
 */
export function clampToDisplays(
  rect: Rect,
  displays: readonly DisplayLike[],
  fallback: DisplayLike,
): Rect {
  const visible = displays.reduce((total, display) => total + visibleArea(rect, display), 0)
  if (visible > (rect.width * rect.height) / 2) return rect
  const { workArea } = fallback
  const width = Math.min(rect.width, workArea.width)
  const height = Math.min(rect.height, workArea.height)
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  }
}

export function popoutWindowOptions(
  parent: BrowserWindow,
  features: string,
  screen: Pick<Screen, 'getAllDisplays' | 'getPrimaryDisplay'>,
  icon: string,
): BrowserWindowConstructorOptions {
  const { x, y, width, height } = parseWindowFeatures(features)
  // Electron opens a window wherever it is told to, even outside every display.
  const geometry =
    x === undefined || y === undefined
      ? { ...(width && { width }), ...(height && { height }) }
      : clampToDisplays(
          { x, y, width: width ?? DEFAULT_WIDTH, height: height ?? DEFAULT_HEIGHT },
          screen.getAllDisplays(),
          screen.getPrimaryDisplay(),
        )
  return {
    ...geometry,
    parent,
    icon,
    autoHideMenuBar: true,
    // The interface asks for the size of the content. Read as the outer size, it would lose
    // the frame every time a layout is restored.
    useContentSize: true,
    // No preload: the main window renders into the popout, which needs no bridge of its own.
    webPreferences: { ...SECURE_WEB_PREFERENCES },
  }
}
