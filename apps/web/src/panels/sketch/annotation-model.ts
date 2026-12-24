import type { PngSize } from './local-png.ts'
import { MAX_THUMBNAIL_SIDE } from './sample-region.ts'

export const MAX_ANNOTATION_MARKS = 32
export const MIN_ANNOTATION_SIDE = 8

export type AnnotationTool = 'rectangle' | 'arrow'
export type AnnotationPoint = Readonly<{ x: number; y: number }>
export type AnnotationMark = Readonly<{
  tool: AnnotationTool
  from: AnnotationPoint
  to: AnnotationPoint
}>
export type AnnotationHistory = Readonly<{
  marks: readonly AnnotationMark[]
  undone: readonly AnnotationMark[]
}>

type Rect = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>

function history(marks: AnnotationMark[], undone: AnnotationMark[]): AnnotationHistory {
  return Object.freeze({ marks: Object.freeze(marks), undone: Object.freeze(undone) })
}

export const EMPTY_ANNOTATION = history([], [])

export function annotationSizeFits(size: PngSize): boolean {
  return [size.width, size.height].every(
    (side) =>
      Number.isSafeInteger(side) && side >= MIN_ANNOTATION_SIDE && side <= MAX_THUMBNAIL_SIDE,
  )
}

/** The rendered canvas has no letterbox. Both axes map to real crop pixels, including its edges. */
export function annotationPoint(
  rect: Rect,
  size: PngSize,
  x: number,
  y: number,
  clamp: boolean,
): AnnotationPoint | null {
  if (
    !annotationSizeFits(size) ||
    ![rect.left, rect.top, rect.width, rect.height, x, y].every(Number.isFinite) ||
    rect.width <= 0 ||
    rect.height <= 0
  )
    return null
  const u = (x - rect.left) / rect.width
  const v = (y - rect.top) / rect.height
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null
  if (!clamp && (u < 0 || u > 1 || v < 0 || v > 1)) return null
  const pixel = (fraction: number, side: number) =>
    Math.min(side - 1, Math.floor(Math.max(0, Math.min(1, fraction)) * side))
  return Object.freeze({ x: pixel(u, size.width), y: pixel(v, size.height) })
}

function pointFits(point: AnnotationPoint, size: PngSize): boolean {
  return (
    !!point &&
    Number.isSafeInteger(point.x) &&
    Number.isSafeInteger(point.y) &&
    point.x >= 0 &&
    point.x < size.width &&
    point.y >= 0 &&
    point.y < size.height
  )
}

function markFits(mark: AnnotationMark, size: PngSize): boolean {
  if (
    !mark ||
    !annotationSizeFits(size) ||
    !pointFits(mark.from, size) ||
    !pointFits(mark.to, size)
  )
    return false
  const dx = Math.abs(mark.to.x - mark.from.x)
  const dy = Math.abs(mark.to.y - mark.from.y)
  return mark.tool === 'rectangle'
    ? dx >= 2 && dy >= 2
    : mark.tool === 'arrow' && Math.hypot(dx, dy) >= 3
}

/** Reject clicks and degenerate shapes, never retain mutable caller-supplied points. */
export function annotationMark(
  tool: AnnotationTool,
  from: AnnotationPoint,
  to: AnnotationPoint,
  size: PngSize,
): AnnotationMark | null {
  try {
    const mark = Object.freeze({
      tool,
      from: Object.freeze({ x: from.x, y: from.y }),
      to: Object.freeze({ x: to.x, y: to.y }),
    })
    return markFits(mark, size) ? mark : null
  } catch {
    return null
  }
}

function boundedHistory(state: AnnotationHistory): boolean {
  return state.marks.length + state.undone.length <= MAX_ANNOTATION_MARKS
}

/** Each gesture adds one shape; undo and redo never allocate an unbounded point history. */
export function appendAnnotation(
  state: AnnotationHistory,
  mark: AnnotationMark,
  size: PngSize,
): AnnotationHistory {
  if (
    !mark ||
    !boundedHistory(state) ||
    state.marks.length >= MAX_ANNOTATION_MARKS ||
    !state.marks.every((entry) => markFits(entry, size))
  )
    return state
  const accepted = annotationMark(mark.tool, mark.from, mark.to, size)
  return accepted ? history([...state.marks, accepted], []) : state
}

export function undoAnnotation(state: AnnotationHistory): AnnotationHistory {
  const last = state.marks.at(-1)
  return last && boundedHistory(state)
    ? history(state.marks.slice(0, -1), [...state.undone, last])
    : state
}

export function redoAnnotation(state: AnnotationHistory): AnnotationHistory {
  const last = state.undone.at(-1)
  return last && boundedHistory(state)
    ? history([...state.marks, last], state.undone.slice(0, -1))
    : state
}

/** Arrowhead length scales with local raster size; wings are clipped to the same pixel bounds. */
function shape(mark: AnnotationMark, size: PngSize): readonly AnnotationPoint[] {
  const { from, to } = mark
  if (mark.tool === 'rectangle') {
    return [from, { x: to.x, y: from.y }, to, { x: from.x, y: to.y }, from]
  }
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.hypot(dx, dy)
  const head = Math.min(16, length / 2, Math.max(3, Math.min(size.width, size.height) / 5))
  const ux = dx / length
  const uy = dy / length
  function wing(side: number): AnnotationPoint {
    return {
      x: Math.max(0, Math.min(size.width - 1, to.x - ux * head - uy * head * 0.55 * side)),
      y: Math.max(0, Math.min(size.height - 1, to.y - uy * head + ux * head * 0.55 * side)),
    }
  }
  return [from, to, wing(1), to, wing(-1)]
}

/**
 * Recompose a separate bounded raster synchronously. Never read back pixels or modify the raw
 * crop. A dark outline and a light stroke keep shapes visible over both kinds of background.
 */
export function paintAnnotation(
  raw: HTMLCanvasElement,
  composed: HTMLCanvasElement,
  size: PngSize,
  marks: readonly AnnotationMark[],
  isCurrent = () => true,
): boolean {
  const matches = () =>
    raw !== composed &&
    raw.ownerDocument === composed.ownerDocument &&
    annotationSizeFits(size) &&
    raw.width === size.width &&
    raw.height === size.height
  const current = () => matches() && isCurrent() && matches()
  const targetCurrent = () =>
    composed.width === size.width &&
    composed.height === size.height &&
    current() &&
    composed.width === size.width &&
    composed.height === size.height
  try {
    if (!current()) return false
    const count = marks.length
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_ANNOTATION_MARKS) return false
    const paths: (readonly AnnotationPoint[])[] = []
    for (let i = 0; i < count; i++) {
      const mark = marks[i]
      const snapshot = mark ? annotationMark(mark.tool, mark.from, mark.to, size) : null
      if (!snapshot || !current()) return false
      paths.push(shape(snapshot, size))
    }
    const style = composed.ownerDocument.defaultView?.getComputedStyle(composed)
    const outline = style?.getPropertyValue('--bk-color-annotation-outline').trim()
    const ink = style?.getPropertyValue('--bk-color-annotation-ink').trim()
    if (!outline || !ink || outline === ink || !current()) return false
    const probe = composed.ownerDocument.createElement('span').style
    probe.color = outline
    if (!probe.color) return false
    probe.color = ''
    probe.color = ink
    if (!probe.color || !current()) return false
    // Setting only the destination dimensions resets transform, clipping and compositing state.
    composed.width = size.width
    composed.height = size.height
    const ctx = composed.getContext('2d')
    if (!ctx || ctx.canvas !== composed || !targetCurrent()) return false
    ctx.strokeStyle = outline
    const resolvedOutline = ctx.strokeStyle
    ctx.strokeStyle = ink
    const resolvedInk = ctx.strokeStyle
    ctx.strokeStyle = outline
    if (
      typeof resolvedOutline !== 'string' ||
      typeof resolvedInk !== 'string' ||
      resolvedOutline === resolvedInk ||
      ctx.strokeStyle !== resolvedOutline ||
      !targetCurrent()
    )
      return false
    ctx.globalCompositeOperation = 'copy'
    ctx.imageSmoothingEnabled = false
    const draw = ctx.drawImage
    if (!targetCurrent()) return false
    Reflect.apply(draw, ctx, [raw, 0, 0])
    if (!targetCurrent()) return false
    ctx.globalCompositeOperation = 'source-over'
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const outer = Math.max(2, Math.min(5, Math.min(size.width, size.height) / 80))
    for (const points of paths) {
      if (!targetCurrent()) return false
      ctx.beginPath()
      ctx.moveTo(points[0]!.x + 0.5, points[0]!.y + 0.5)
      for (const point of points.slice(1)) ctx.lineTo(point.x + 0.5, point.y + 0.5)
      ctx.lineWidth = outer
      ctx.strokeStyle = resolvedOutline
      const stroke = ctx.stroke
      if (!targetCurrent()) return false
      Reflect.apply(stroke, ctx, [])
      if (!targetCurrent()) return false
      ctx.lineWidth = outer / 2
      ctx.strokeStyle = resolvedInk
      const innerStroke = ctx.stroke
      if (!targetCurrent()) return false
      Reflect.apply(innerStroke, ctx, [])
    }
    return targetCurrent()
  } catch {
    return false
  }
}
