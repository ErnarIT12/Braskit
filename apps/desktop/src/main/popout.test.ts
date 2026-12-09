import type { BrowserWindow, Screen } from 'electron'
import { expect, test, vi } from 'vitest'
import { clampToDisplays, parseWindowFeatures, popoutWindowOptions } from './popout.ts'

const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
const left = { workArea: { x: -1920, y: 0, width: 1920, height: 1040 } }
const size = { width: 400, height: 300 }

test('reads the position and size from window features', () => {
  expect(parseWindowFeatures('left=10,top=20,width=300,height=200')).toEqual({
    x: 10,
    y: 20,
    width: 300,
    height: 200,
  })
  expect(parseWindowFeatures('popup, left=-1500.4, top=0 ,width=400.6,height=300')).toEqual({
    x: -1500,
    y: 0,
    width: 401,
    height: 300,
  })
})

test('ignores features that are missing or not usable', () => {
  expect(parseWindowFeatures('')).toEqual({})
  expect(parseWindowFeatures('popup,noopener')).toEqual({})
  expect(parseWindowFeatures('left=,top=abc,width=0,height=-5')).toEqual({})
  expect(parseWindowFeatures('width=Infinity,height=300')).toEqual({ height: 300 })
})

test('reads feature names in any case', () => {
  expect(parseWindowFeatures('LEFT=1,Top=2, WIDTH=300 ,hEiGhT=200')).toEqual({
    x: 1,
    y: 2,
    width: 300,
    height: 200,
  })
})

test('lets the last usable value of a repeated feature win', () => {
  expect(parseWindowFeatures('width=300,width=500')).toEqual({ width: 500 })
  expect(parseWindowFeatures('width=300,width=abc,width=0,width=99999')).toEqual({ width: 300 })
  expect(parseWindowFeatures('left=5,LEFT=-7')).toEqual({ x: -7 })
})

test('accepts a pair only with exactly one equals sign', () => {
  expect(parseWindowFeatures('left=10=20,top=5')).toEqual({ y: 5 })
  expect(parseWindowFeatures('left==10,width')).toEqual({})
})

test('accepts plain decimal numbers only', () => {
  expect(parseWindowFeatures('left=1e9,top=0x10,width=1e3,height=0b11')).toEqual({})
  expect(parseWindowFeatures('left= ,top=+,width=.5,height=5.')).toEqual({})
  expect(parseWindowFeatures('left=+12,top=-3.5')).toEqual({ x: 12, y: -3 })
  const huge = '9'.repeat(400)
  expect(parseWindowFeatures(`left=${huge},top=1`)).toEqual({ y: 1 })
})

test('turns a negative zero into zero', () => {
  const rect = parseWindowFeatures('left=-0,top=-0.4')
  expect(Object.is(rect.x, 0)).toBe(true)
  expect(Object.is(rect.y, 0)).toBe(true)
})

test('ignores a size beyond any display but not a distant position', () => {
  expect(parseWindowFeatures('width=16384,height=16385')).toEqual({ width: 16384 })
  expect(parseWindowFeatures('width=1000000,height=2e4')).toEqual({})
  expect(parseWindowFeatures('left=1000000,top=-1000000')).toEqual({ x: 1000000, y: -1000000 })
})

test('centres a window from a display that is gone', () => {
  const rect = { x: 30000, y: 30000, ...size }
  expect(clampToDisplays(rect, [primary], primary)).toEqual({ x: 760, y: 370, ...size })
  const offset = { workArea: { x: 100, y: 50, width: 1000, height: 800 } }
  expect(clampToDisplays(rect, [offset], offset)).toEqual({ x: 400, y: 300, ...size })
})

test('keeps a window that is more than half visible', () => {
  const rect = { x: 1700, y: 100, ...size }
  expect(clampToDisplays(rect, [primary], primary)).toEqual(rect)
  // Spread over two displays, with less than half on each.
  const spanning = { x: -180, y: 900, ...size }
  const below = { workArea: { x: -180, y: 1040, width: 360, height: 800 } }
  expect(clampToDisplays(spanning, [primary, left, below], primary)).toEqual(spanning)
})

test('moves a window that is mostly off screen', () => {
  const rect = { x: 1720, y: 100, ...size }
  expect(clampToDisplays(rect, [primary], primary)).toEqual({ x: 760, y: 370, ...size })
})

test('keeps a window on a display left of the primary one', () => {
  const rect = { x: -1500, y: 200, ...size }
  expect(clampToDisplays(rect, [primary, left], primary)).toEqual(rect)
})

test('keeps a window on a display above the primary one', () => {
  const above = { workArea: { x: 0, y: -1040, width: 1920, height: 1040 } }
  const rect = { x: 200, y: -800, ...size }
  expect(clampToDisplays(rect, [primary, above], primary)).toEqual(rect)
  // Without that display the same position is off screen.
  expect(clampToDisplays(rect, [primary], primary)).toEqual({ x: 760, y: 370, ...size })
})

test('shrinks a moved window that is larger than the fallback display', () => {
  const rect = { x: 30000, y: 30000, width: 4000, height: 3000 }
  expect(clampToDisplays(rect, [primary], primary)).toEqual({
    x: 0,
    y: 0,
    width: 1920,
    height: 1040,
  })
})

const parent = {} as BrowserWindow
const icon = '/app/resources/icon.png'
function fakeScreen() {
  return {
    getAllDisplays: vi.fn(() => [primary, left]),
    getPrimaryDisplay: vi.fn(() => primary),
  } as unknown as Screen
}
const base = {
  parent,
  icon,
  autoHideMenuBar: true,
  // Without this the size would include the frame, and the content would shrink on each restore.
  useContentSize: true,
  webPreferences: {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
  },
}

test('opens a sandboxed child window without a preload, on a visible display', () => {
  const features = 'popup,left=30000,top=30000,width=400,height=300'
  const options = popoutWindowOptions(parent, features, fakeScreen(), icon)
  expect(options).toEqual({ ...base, x: 760, y: 370, ...size })
  expect(options.webPreferences).not.toHaveProperty('preload')
})

test('passes only the size when no position was asked for', () => {
  const screen = fakeScreen()
  expect(popoutWindowOptions(parent, 'width=400,height=300', screen, icon)).toEqual({
    ...base,
    ...size,
  })
  expect(popoutWindowOptions(parent, 'left=10', screen, icon)).toEqual(base)
  expect(screen.getAllDisplays).not.toHaveBeenCalled()
})

test('assumes the default window size when only a position was asked for', () => {
  expect(popoutWindowOptions(parent, 'left=10,top=20', fakeScreen(), icon)).toEqual({
    ...base,
    x: 10,
    y: 20,
    width: 800,
    height: 600,
  })
})
