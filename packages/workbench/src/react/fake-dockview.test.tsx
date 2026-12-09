// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { FakeDockviewReact, mounted } from '../../test/fake-dockview.ts'

afterEach(() => {
  cleanup()
  mounted.length = 0
})

test('the fake reports ready once per instance, also under strict mode', () => {
  const onReady = vi.fn()
  render(
    <StrictMode>
      <FakeDockviewReact components={{}} onReady={onReady} />
    </StrictMode>,
  )
  expect(onReady).toHaveBeenCalledTimes(1)
  expect(mounted).toHaveLength(1)
})
