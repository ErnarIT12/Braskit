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

test('redoes in drawing order without moving history across projects or the shared board', () => {
  const store = createSketchBoards()
  const a = [{ x: 1, y: 1 }]
  const b = [{ x: 2, y: 2 }]
  const c = [{ x: 3, y: 3 }]
  store.add('alpha', a)
  store.add('alpha', b)
  store.add('alpha', c)
  store.add('beta', c)
  store.add(null, b)
  store.undo('alpha')
  store.undo('alpha')
  store.undo('beta')
  store.redo('alpha')
  expect(store.get('alpha')).toEqual([a, b])
  expect(store.canRedo('alpha')).toBe(true)
  store.redo('alpha')
  store.redo('alpha')
  expect(store.get('alpha')).toEqual([a, b, c])
  expect(store.canRedo('alpha')).toBe(false)
  expect(store.get('beta')).toEqual([])
  expect(store.canRedo('beta')).toBe(true)
  expect(store.get(null)).toEqual([b])
})

test('only a valid new stroke branches its board history', () => {
  const store = createSketchBoards()
  const a = [{ x: 1, y: 1 }]
  const b = [{ x: 2, y: 2 }]
  store.add('alpha', a)
  store.add('beta', b)
  store.undo('alpha')
  store.undo('beta')
  store.add('alpha', [])
  store.add(
    'alpha',
    Array.from({ length: MAX_POINTS + 1 }, () => ({ x: 0, y: 0 })),
  )
  expect(store.canRedo('alpha')).toBe(true)
  store.add('alpha', b)
  expect(store.get('alpha')).toEqual([b])
  expect(store.canRedo('alpha')).toBe(false)
  expect(store.canRedo('beta')).toBe(true)
})

test('redo-only boards and visible plus redo history remain bounded', () => {
  const store = createSketchBoards()
  const stroke = [{ x: 1, y: 1 }]
  for (let i = 0; i < MAX_BOARDS; i++) {
    const scope = String(i)
    store.add(scope, stroke)
    store.undo(scope)
  }
  expect(store.canAdd(null)).toBe(false)
  store.add(null, stroke)
  expect(store.get(null)).toEqual([])
  store.clear('0')
  expect(store.canRedo('0')).toBe(false)
  expect(store.canAdd(null)).toBe(true)
  for (let i = 0; i < MAX_STROKES; i++) store.add(null, stroke)
  for (let i = 0; i < MAX_STROKES; i++) store.undo(null)
  expect(store.get(null)).toEqual([])
  expect(store.canAdd(null)).toBe(true)
  for (let i = 0; i <= MAX_STROKES; i++) store.redo(null)
  expect(store.get(null)).toHaveLength(MAX_STROKES)
  expect(store.canRedo(null)).toBe(false)
  expect(store.canAdd(null)).toBe(false)
})
