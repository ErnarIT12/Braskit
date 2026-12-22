import { HEIGHT, WIDTH, type Point } from './model.ts'

export type SampleRegion = Readonly<{ x: number; y: number; width: number; height: number }>
type Size = Pick<SampleRegion, 'width' | 'height'>
export const SAMPLE_BOUNDS: SampleRegion = { x: 0, y: 0, width: WIDTH, height: HEIGHT }
export const MIN_REGION_SIDE = 16

/** Contain-fit in the same world used to paint and hit-test the image. */
export function fitSampleImage(size: Size): SampleRegion {
  const scale = Math.min(WIDTH / size.width, HEIGHT / size.height)
  const width = Math.max(1, Math.round(size.width * scale))
  const height = Math.max(1, Math.round(size.height * scale))
  return { x: Math.floor((WIDTH - width) / 2), y: Math.floor((HEIGHT - height) / 2), width, height }
}

export function pointInSample(point: Point, bounds: SampleRegion): boolean {
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  )
}

export function clampSamplePoint(point: Point, bounds = SAMPLE_BOUNDS): Point | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  return {
    x: Math.round(Math.max(bounds.x, Math.min(bounds.x + bounds.width, point.x))),
    y: Math.round(Math.max(bounds.y, Math.min(bounds.y + bounds.height, point.y))),
  }
}

export function sampleRegion(from: Point, to: Point, bounds = SAMPLE_BOUNDS): SampleRegion | null {
  const a = clampSamplePoint(from, bounds)
  const b = clampSamplePoint(to, bounds)
  if (!a || !b) return null
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  }
}

export function acceptedSampleRegion(
  from: Point,
  to: Point,
  bounds = SAMPLE_BOUNDS,
): SampleRegion | null {
  const region = sampleRegion(from, to, bounds)
  if (
    !region ||
    region.width < Math.min(MIN_REGION_SIDE, bounds.width) ||
    region.height < Math.min(MIN_REGION_SIDE, bounds.height)
  )
    return null
  return region
}

export function sourceRegionSize(region: SampleRegion, bounds: SampleRegion, source: Size): Size {
  const x = ((region.x - bounds.x) * source.width) / bounds.width
  const y = ((region.y - bounds.y) * source.height) / bounds.height
  const right = ((region.x + region.width - bounds.x) * source.width) / bounds.width
  const bottom = ((region.y + region.height - bounds.y) * source.height) / bounds.height
  return { width: Math.ceil(right) - Math.floor(x), height: Math.ceil(bottom) - Math.floor(y) }
}
