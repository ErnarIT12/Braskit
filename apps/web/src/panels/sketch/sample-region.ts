import { HEIGHT, WIDTH, type Point } from './model.ts'

export type SampleRegion = Readonly<{ x: number; y: number; width: number; height: number }>
export const MIN_REGION_SIDE = 16

export function clampSamplePoint(point: Point): Point | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  return {
    x: Math.round(Math.max(0, Math.min(WIDTH, point.x))),
    y: Math.round(Math.max(0, Math.min(HEIGHT, point.y))),
  }
}

export function sampleRegion(from: Point, to: Point): SampleRegion | null {
  const a = clampSamplePoint(from)
  const b = clampSamplePoint(to)
  if (!a || !b) return null
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  }
}

export function acceptedSampleRegion(from: Point, to: Point): SampleRegion | null {
  const region = sampleRegion(from, to)
  if (!region || region.width < MIN_REGION_SIDE || region.height < MIN_REGION_SIDE) return null
  return region
}
