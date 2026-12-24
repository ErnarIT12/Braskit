import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  annotationSizeFits,
  annotationPoint,
  annotationMark,
  appendAnnotation,
  undoAnnotation,
  redoAnnotation,
  EMPTY_ANNOTATION,
  MAX_ANNOTATION_MARKS,
  paintAnnotation,
} from './annotation-model.ts'
afterEach(() => vi.restoreAllMocks())
const annotationSurfaces = new WeakSet<Element>()
beforeEach(() => {
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
    annotationSurfaces.has(element)
      ? (element as HTMLCanvasElement).style
      : computed(element, pseudo),
  )
})
const size = { width: 64, height: 32 }
const rect = { left: 100, top: 50, width: 128, height: 64 }
const rectangle = annotationMark('rectangle', { x: 8, y: 5 }, { x: 30, y: 20 }, size)!
const arrow = annotationMark('arrow', { x: 63, y: 31 }, { x: 0, y: 0 }, size)!
test('maps finite actual crop pixels and clamps only continuation points', () => {
  expect(annotationSizeFits({ width: 8, height: 640 })).toBe(true)
  for (const s of [
    { width: 7, height: 640 },
    { width: 641, height: 8 },
    { width: NaN, height: 8 },
    { width: 8.5, height: 8 },
  ])
    expect(annotationSizeFits(s)).toBe(false)
  expect(annotationPoint(rect, size, 100, 50, false)).toEqual({ x: 0, y: 0 })
  expect(annotationPoint(rect, size, 164, 82, false)).toEqual({ x: 32, y: 16 })
  expect(annotationPoint(rect, size, 228, 114, false)).toEqual({ x: 63, y: 31 })
  expect(annotationPoint(rect, size, 99, 115, false)).toBeNull()
  expect(annotationPoint(rect, size, 99, 115, true)).toEqual({ x: 0, y: 31 })
  expect(annotationPoint({ ...rect, width: 0 }, size, 1, 1, true)).toBeNull()
  expect(annotationPoint(rect, size, Infinity, 1, true)).toBeNull()
})
test('bounds shape geometry and immutable history at 32 marks', () => {
  const from = { x: 2, y: 3 }
  const mark = annotationMark('rectangle', from, { x: 10, y: 12 }, size)!
  from.x = 50
  expect(mark.from.x).toBe(2)
  expect(Object.isFrozen(mark.from)).toBe(true)
  expect(annotationMark('rectangle', { x: 0, y: 0 }, { x: 1, y: 12 }, size)).toBeNull()
  expect(annotationMark('arrow', { x: 1, y: 1 }, { x: 2, y: 1 }, size)).toBeNull()
  expect(annotationMark('arrow', { x: 0, y: 0 }, { x: 64, y: 2 }, size)).toBeNull()
  let h = EMPTY_ANNOTATION
  for (let i = 0; i < MAX_ANNOTATION_MARKS; i++) h = appendAnnotation(h, rectangle, size)
  expect(h.marks).toHaveLength(32)
  expect(appendAnnotation(h, arrow, size)).toBe(h)
  const undone = undoAnnotation(h)
  expect(undone.marks).toHaveLength(31)
  expect(redoAnnotation(undone)).toEqual(h)
  const replaced = appendAnnotation(undone, arrow, size)
  expect(replaced.undone).toEqual([])
  expect(replaced.marks.at(-1)).toEqual(arrow)
  expect(EMPTY_ANNOTATION.marks).toEqual([])
})
function surfaces() {
  const raw = document.createElement('canvas')
  raw.width = size.width
  raw.height = size.height
  const composed = document.createElement('canvas')
  composed.style.setProperty('--bk-color-annotation-outline', 'black')
  composed.style.setProperty('--bk-color-annotation-ink', 'white')
  // Resolve the explicit inline tokens for detached synthetic canvas fixtures.
  annotationSurfaces.add(composed)
  const strokes: { width: number; color: string }[] = []
  const ctx = {
    canvas: composed,
    strokeStyle: 'black',
    lineWidth: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    lineCap: 'butt',
    lineJoin: 'miter',
    drawImage: vi.fn<(source: HTMLCanvasElement, x: number, y: number) => void>(),
    beginPath: vi.fn(),
    moveTo: vi.fn<(x: number, y: number) => void>(),
    lineTo: vi.fn<(x: number, y: number) => void>(),
    stroke: vi.fn(),
  }
  ctx.drawImage.mockImplementation(() => {
    expect(ctx.globalCompositeOperation).toBe('copy')
  })
  ctx.stroke.mockImplementation(() => {
    strokes.push({ width: ctx.lineWidth, color: ctx.strokeStyle })
  })
  const sourceContext = vi.spyOn(raw, 'getContext')
  const targetContext = vi
    .spyOn(composed, 'getContext')
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  return { raw, composed, ctx, strokes, sourceContext, targetContext }
}
test('copies only the source raster exactly once then outlines two bounded shapes', () => {
  const f = surfaces()
  expect(paintAnnotation(f.raw, f.composed, size, [rectangle, arrow])).toBe(true)
  expect([f.composed.width, f.composed.height]).toEqual([64, 32])
  expect(f.ctx.drawImage).toHaveBeenCalledExactlyOnceWith(f.raw, 0, 0)
  expect(f.sourceContext).not.toHaveBeenCalled()
  expect([f.raw.width, f.raw.height]).toEqual([64, 32])
  expect(f.ctx.moveTo.mock.calls[0]).toEqual([8.5, 5.5])
  expect(f.ctx.lineTo.mock.calls.slice(0, 4)).toEqual([
    [30.5, 5.5],
    [30.5, 20.5],
    [8.5, 20.5],
    [8.5, 5.5],
  ])
  for (const [x, y] of [...f.ctx.moveTo.mock.calls, ...f.ctx.lineTo.mock.calls]) {
    expect(Number.isFinite(x) && x >= 0.5 && x <= 63.5).toBe(true)
    expect(Number.isFinite(y) && y >= 0.5 && y <= 31.5).toBe(true)
  }
  expect(f.strokes).toEqual([
    { width: 2, color: 'black' },
    { width: 1, color: 'white' },
    { width: 2, color: 'black' },
    { width: 1, color: 'white' },
  ])
})
test('rejects wrong surface, bad bounds, extra marks, invalid theme values, revoked scope before copy', () => {
  const f = surfaces()
  expect(paintAnnotation(f.raw, f.raw, size, [rectangle])).toBe(false)
  expect(paintAnnotation(f.raw, f.composed, { width: 63, height: 32 }, [rectangle])).toBe(false)
  expect(paintAnnotation(f.raw, f.composed, size, Array(33).fill(rectangle))).toBe(false)
  expect(paintAnnotation(f.raw, f.composed, size, [{ ...rectangle, to: { x: NaN, y: 1 } }])).toBe(
    false,
  )
  expect(paintAnnotation(f.raw, f.composed, size, [rectangle], () => false)).toBe(false)
  expect(f.targetContext).not.toHaveBeenCalled()
  f.composed.style.setProperty('--bk-color-annotation-ink', 'not-a-color')
  expect(paintAnnotation(f.raw, f.composed, size, [rectangle])).toBe(false)
  expect(f.ctx.drawImage).not.toHaveBeenCalled()
})

test('revocation while retrieving the native draw or stroke prevents that physical operation', () => {
  const first = surfaces()
  let live = true
  const draw = first.ctx.drawImage
  Object.defineProperty(first.ctx, 'drawImage', {
    get() {
      live = false
      return draw
    },
  })
  expect(paintAnnotation(first.raw, first.composed, size, [rectangle], () => live)).toBe(false)
  expect(draw).not.toHaveBeenCalled()
  const second = surfaces()
  const stroke = second.ctx.stroke
  Object.defineProperty(second.ctx, 'stroke', {
    get() {
      live = false
      return stroke
    },
  })
  live = true
  expect(paintAnnotation(second.raw, second.composed, size, [rectangle], () => live)).toBe(false)
  expect(second.ctx.drawImage).toHaveBeenCalledExactlyOnceWith(second.raw, 0, 0)
  expect(stroke).not.toHaveBeenCalled()
})
