import { expect, test } from 'vitest'
import { HEIGHT, WIDTH } from './model.ts'
import {
  acceptedSampleRegion,
  clampSamplePoint,
  fitSampleImage,
  MIN_REGION_SIDE,
  pointInSample,
  sampleRegion,
  sourceRegionSize,
} from './sample-region.ts'

test('normalizes reversed corners, rounds and clamps at the preview bounds', () => {
  expect(sampleRegion({ x: WIDTH + 30, y: HEIGHT + 10 }, { x: -17, y: 5.6 })).toEqual({
    x: 0,
    y: 6,
    width: WIDTH,
    height: HEIGHT - 6,
  })
  expect(clampSamplePoint({ x: -100, y: HEIGHT + 1 })).toEqual({ x: 0, y: HEIGHT })
  expect(sampleRegion({ x: Number.POSITIVE_INFINITY, y: 4 }, { x: 0, y: 0 })).toBeNull()
})

test('accepts the exact minimum side but refuses lines and tiny areas', () => {
  const origin = { x: 5, y: 10 }
  expect(acceptedSampleRegion(origin, { x: 5, y: 300 })).toBeNull()
  expect(acceptedSampleRegion(origin, { x: 4 + MIN_REGION_SIDE, y: 40 })).toBeNull()
  expect(acceptedSampleRegion(origin, { x: 5 + MIN_REGION_SIDE, y: 10 + MIN_REGION_SIDE })).toEqual(
    {
      x: 5,
      y: 10,
      width: MIN_REGION_SIDE,
      height: MIN_REGION_SIDE,
    },
  )
})

test('contains a portrait, clamps to its actual image and reports source pixels', () => {
  const size = { width: 100, height: 200 }
  const bounds = fitSampleImage(size)
  expect(bounds).toEqual({ x: 400, y: 0, width: 400, height: 800 })
  expect(pointInSample({ x: 399, y: 400 }, bounds)).toBe(false)
  expect(clampSamplePoint({ x: 100, y: 999 }, bounds)).toEqual({ x: 400, y: 800 })
  const region = acceptedSampleRegion({ x: 490, y: 150 }, { x: 430, y: 50 }, bounds)
  expect(region).not.toBeNull()
  expect(region && sourceRegionSize(region, bounds, size)).toEqual({ width: 16, height: 26 })
})

test('allows a full thin axis instead of making extreme aspect images unselectable', () => {
  const size = { width: 1, height: 8192 }
  const bounds = fitSampleImage(size)
  expect(bounds.width).toBe(1)
  const region = acceptedSampleRegion(
    { x: bounds.x + 1, y: bounds.height },
    { x: bounds.x, y: 0 },
    bounds,
  )
  expect(region && sourceRegionSize(region, bounds, size)).toEqual(size)
})
