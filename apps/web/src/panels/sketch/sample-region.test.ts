import { expect, test } from 'vitest'
import { HEIGHT, WIDTH } from './model.ts'
import {
  acceptedSampleRegion,
  clampSamplePoint,
  MIN_REGION_SIDE,
  sampleRegion,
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
