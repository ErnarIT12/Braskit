import { expect, test } from 'vitest'
import {
  appendPoint,
  boardPoint,
  createSketchBoards,
  MAX_BOARDS,
  MAX_POINTS,
  MAX_STROKES,
} from './model.ts'

test('clips captured pointer movement but does not start a stroke in a letterbox', () => {
  const bounds = { left: 30, top: 40, width: 1200, height: 900 }
  expect(boardPoint(bounds, 30, 45, false)).toBeNull()
  expect(boardPoint(bounds, 30, 45, true)).toEqual({ x: 0, y: 0 })
  expect(boardPoint(bounds, 630, 490, false)).toEqual({ x: 600, y: 400 })
  expect(boardPoint({ left: 0, top: 0, width: 600, height: 400 }, 300, 200, false)).toEqual({
    x: 600,
    y: 400,
  })
  expect(boardPoint(bounds, Infinity, 0, true)).toBeNull()
})

test('keeps different projects and the shared board separate', () => {
  const store = createSketchBoards()
  const a = [{ x: 1, y: 2 }],
    b = [{ x: 3, y: 4 }]
  store.add('alpha', a)
  store.add('beta', b)
  store.undo('beta')
  expect(store.get('alpha')).toEqual([a])
  expect(store.get('beta')).toEqual([])
  expect(store.get(null)).toEqual([])
  store.add(null, b)
  store.clear('alpha')
  expect(store.get(null)).toEqual([b])
})

test('deduplicates repeated samples and caps strokes and occupied boards', () => {
  const point = { x: 0, y: 0 }
  const initial = [point]
  expect(appendPoint(initial, point)).toBe(initial)
  const full = Array.from({ length: MAX_POINTS }, (_, i) => ({ x: i, y: 0 }))
  expect(appendPoint(full, { x: MAX_POINTS, y: 0 })).toBe(full)
  const store = createSketchBoards()
  for (let i = 0; i < MAX_STROKES + 2; i++) store.add('alpha', initial)
  expect(store.get('alpha')).toHaveLength(MAX_STROKES)
  expect(store.canAdd('alpha')).toBe(false)
  for (let i = 1; i < MAX_BOARDS; i++) store.add('other' + i, initial)
  expect(store.canAdd(null)).toBe(false)
  store.clear('alpha')
  expect(store.canAdd(null)).toBe(true)
})
