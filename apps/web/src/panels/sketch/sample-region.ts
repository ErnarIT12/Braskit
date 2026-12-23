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

/** Map both edges into original pixel space; the right and bottom edges are exclusive. */
export function sourceRect(
  region: SampleRegion,
  bounds: SampleRegion,
  source: Size,
): SampleRegion | null {
  if (
    ![...Object.values(region), ...Object.values(bounds), source.width, source.height].every(
      Number.isSafeInteger,
    ) ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    source.width <= 0 ||
    source.height <= 0 ||
    region.width <= 0 ||
    region.height <= 0
  )
    return null
  const edge = (value: number, start: number, span: number, pixels: number) =>
    (Math.max(0, Math.min(span, value - start)) * pixels) / span
  const x = Math.floor(edge(region.x, bounds.x, bounds.width, source.width))
  const y = Math.floor(edge(region.y, bounds.y, bounds.height, source.height))
  const right = Math.ceil(edge(region.x + region.width, bounds.x, bounds.width, source.width))
  const bottom = Math.ceil(edge(region.y + region.height, bounds.y, bounds.height, source.height))
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}

export function sourceRegionSize(region: SampleRegion, bounds: SampleRegion, source: Size): Size {
  const rect = sourceRect(region, bounds, source)
  return { width: rect?.width ?? 0, height: rect?.height ?? 0 }
}

export const MAX_THUMBNAIL_SIDE = 640

export function thumbnailSize(region: Size): Size {
  const scale = Math.min(1, MAX_THUMBNAIL_SIDE / Math.max(region.width, region.height))
  return {
    width: Math.max(1, Math.round(region.width * scale)),
    height: Math.max(1, Math.round(region.height * scale)),
  }
}
