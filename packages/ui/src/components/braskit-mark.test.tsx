// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { BraskitMark } from './braskit-mark.tsx'

afterEach(cleanup)

test('draws the mark in the current text color at the default size', () => {
  const { container } = render(<BraskitMark />)
  const svg = container.querySelector('svg')!
  expect(svg.getAttribute('viewBox')).toBe('0 0 512 512')
  expect(svg.getAttribute('fill')).toBe('currentColor')
  expect(svg.getAttribute('aria-hidden')).toBe('true')
  expect([svg.getAttribute('width'), svg.getAttribute('height')]).toEqual(['24', '24'])
  // No color and no size in a style attribute: the mark follows the page.
  expect(svg.getAttribute('style')).toBeNull()
  const path = svg.querySelector('path')!
  expect(path.getAttribute('fill-rule')).toBe('evenodd')
  expect(path.getAttribute('d')).toMatch(/^M 224\.09 150\.15 .* Z$/)
})

test('takes the width and height from the size prop', () => {
  const { container } = render(<BraskitMark size={48} />)
  const svg = container.querySelector('svg')!
  expect([svg.getAttribute('width'), svg.getAttribute('height')]).toEqual(['48', '48'])
})

test('passes other svg attributes through', () => {
  const { container } = render(<BraskitMark data-testid="mark" />)
  expect(container.querySelector('svg')!.getAttribute('data-testid')).toBe('mark')
})

test('clips every mark with an id of its own', () => {
  const { container } = render(
    <>
      <BraskitMark />
      <BraskitMark />
    </>,
  )
  const ids = [...container.querySelectorAll('clipPath')].map((clip) => clip.id)
  expect(ids).toHaveLength(2)
  expect(new Set(ids).size).toBe(2)
  for (const [index, clip] of [...container.querySelectorAll('clipPath')].entries()) {
    expect(container.querySelectorAll('g')[index]!.getAttribute('clip-path')).toBe(
      `url(#${clip.id})`,
    )
  }
})
