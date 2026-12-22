export const WIDTH = 1200
export const HEIGHT = 800
export const MAX_STROKES = 96
export const MAX_POINTS = 192
export const MAX_BOARDS = 24

export type Point = Readonly<{ x: number; y: number }>
export type Stroke = readonly Point[]
export type Drawing = readonly Stroke[]
type Scope = string | null
type Rect = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>

const EMPTY: Drawing = []

export function boardPoint(rect: Rect, x: number, y: number, clamp: boolean): Point | null {
  const scale = Math.min(rect.width / WIDTH, rect.height / HEIGHT)
  if (!(scale > 0) || !Number.isFinite(scale) || !Number.isFinite(x) || !Number.isFinite(y))
    return null
  const localX = (x - rect.left - (rect.width - WIDTH * scale) / 2) / scale
  const localY = (y - rect.top - (rect.height - HEIGHT * scale) / 2) / scale
  if (!Number.isFinite(localX) || !Number.isFinite(localY)) return null
  if (!clamp && (localX < 0 || localX > WIDTH || localY < 0 || localY > HEIGHT)) return null
  return {
    x: Math.round(Math.max(0, Math.min(WIDTH, localX))),
    y: Math.round(Math.max(0, Math.min(HEIGHT, localY))),
  }
}

export function appendPoint(stroke: Stroke, point: Point): Stroke {
  const previous = stroke.at(-1)
  if (previous && previous.x === point.x && previous.y === point.y) return stroke
  if (stroke.length >= MAX_POINTS) return stroke
  return [...stroke, point]
}

/** One store per app renderer, kept outside the dock's per-project remount. */
export function createSketchBoards() {
  const drawings = new Map<Scope, Drawing>()
  const listeners = new Set<() => void>()
  function canAdd(scope: Scope) {
    const drawing = drawings.get(scope)
    return drawing ? drawing.length < MAX_STROKES : drawings.size < MAX_BOARDS
  }

  function put(scope: Scope, drawing: Drawing) {
    if (drawing.length === 0) drawings.delete(scope)
    else drawings.set(scope, drawing)
    for (const listener of listeners) listener()
  }

  return {
    get: (scope: Scope) => drawings.get(scope) ?? EMPTY,
    canAdd,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    add(scope: Scope, stroke: Stroke) {
      if (!canAdd(scope) || stroke.length === 0 || stroke.length > MAX_POINTS) return
      put(scope, [...(drawings.get(scope) ?? EMPTY), stroke])
    },
    undo(scope: Scope) {
      const drawing = drawings.get(scope)
      if (drawing) put(scope, drawing.slice(0, -1))
    },
    clear(scope: Scope) {
      if (drawings.has(scope)) put(scope, EMPTY)
    },
  }
}
