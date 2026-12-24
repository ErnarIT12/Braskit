import { afterEach, expect, test, vi } from 'vitest'
import {
  focusTextareaSurface,
  readTextareaSurface,
  sameDraftSurface,
  selectTextareaSurface,
} from './draft-surface.ts'

const fixtures: HTMLTextAreaElement[] = []
function textarea(value: string) {
  const element = document.createElement('textarea')
  element.value = value
  document.body.append(element)
  fixtures.push(element)
  return element
}
afterEach(() => {
  for (const element of fixtures.splice(0)) element.remove()
  vi.restoreAllMocks()
})

test('reads the real normalized textarea selection and preserves native direction', () => {
  const element = textarea('a\r\n😀\t')
  const display = 'a\n😀\t'
  element.setSelectionRange(2, 4, 'backward')
  const original = readTextareaSurface(element, display)
  expect(original).toEqual({ element, display, range: { start: 2, end: 4 }, direction: 'backward' })
  expect(sameDraftSurface(original!, readTextareaSurface(element, display)!)).toBe(true)
  expect(readTextareaSurface(element, 'a\r\n😀\t')).toBeNull()
  expect(focusTextareaSurface(element, display, () => true)).toBe(true)
  expect(document.activeElement).toBe(element)
  expect(selectTextareaSurface(element, display, { start: 4, end: 5 }, () => true, 'forward')).toBe(
    true,
  )
  const moved = readTextareaSurface(element, display)
  expect(moved?.range).toEqual({ start: 4, end: 5 })
  expect(moved?.direction).toBe('forward')
  expect(sameDraftSurface(original!, moved!)).toBe(false)
  const other = textarea(display)
  other.setSelectionRange(4, 5, 'forward')
  expect(sameDraftSurface(moved!, readTextareaSurface(other, display)!)).toBe(false)
  expect(element.value).toBe(display)
})

test('rejects split surrogate positions, invalid bounds, stale display, detached and foreign-document surfaces', () => {
  const element = textarea('a\r\n😀')
  const display = 'a\n😀'
  element.setSelectionRange(3, 3)
  expect(readTextareaSurface(element, display)).toBeNull()
  element.setSelectionRange(0, 0)
  expect(selectTextareaSurface(element, display, { start: 3, end: 3 }, () => true)).toBe(false)
  expect(selectTextareaSurface(element, display, { start: 0, end: 99 }, () => true)).toBe(false)
  expect(selectTextareaSurface(element, 'stale', { start: 0, end: 1 }, () => true)).toBe(false)
  expect([element.selectionStart, element.selectionEnd]).toEqual([0, 0])
  element.remove()
  expect(readTextareaSurface(element, display)).toBeNull()
  expect(focusTextareaSurface(element, display, () => true)).toBe(false)
  expect(selectTextareaSurface(element, display, { start: 0, end: 1 }, () => true)).toBe(false)
  const doc = document.implementation.createHTMLDocument('Other')
  const foreign = doc.createElement('textarea')
  foreign.value = display
  doc.body.append(foreign)
  expect(readTextareaSurface(foreign, display)).toBeNull()
  expect(focusTextareaSurface(foreign, display, () => true)).toBe(false)
  expect(selectTextareaSurface(foreign, display, { start: 0, end: 1 }, () => true)).toBe(false)
})

test('native method access can retire caller grant before either focus or selection is invoked', () => {
  const element = textarea('abc')
  element.setSelectionRange(0, 0)
  let live = true
  const focus = vi.fn(element.focus.bind(element))
  Object.defineProperty(element, 'focus', {
    configurable: true,
    get() {
      live = false
      return focus
    },
  })
  expect(focusTextareaSurface(element, 'abc', () => live)).toBe(false)
  expect(focus).not.toHaveBeenCalled()
  live = true
  const select = vi.fn(element.setSelectionRange.bind(element))
  Object.defineProperty(element, 'setSelectionRange', {
    configurable: true,
    get() {
      live = false
      return select
    },
  })
  expect(selectTextareaSurface(element, 'abc', { start: 1, end: 2 }, () => live)).toBe(false)
  expect(select).not.toHaveBeenCalled()
  expect([element.selectionStart, element.selectionEnd]).toEqual([0, 0])
})
