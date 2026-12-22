import { createI18n } from '@braskit/i18n'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, test } from 'vitest'
import { WorkbenchProjectContext } from '../../providers.tsx'
import { SketchBoardsContext } from './context.ts'
import { createSketchBoards } from './model.ts'
import { sketchPanel } from './SketchPanel.tsx'

afterEach(cleanup)

function setup() {
  const boards = createSketchBoards()
  const i18n = createI18n('en')
  const Panel = sketchPanel.component
  function view(project: string | null) {
    return (
      <I18nextProvider i18n={i18n}>
        <SketchBoardsContext value={boards}>
          <WorkbenchProjectContext value={project}>
            <Panel
              key={project}
              panelId="sketch"
              params={{}}
              api={{ setTitle() {}, close() {}, updateParams() {} }}
            />
          </WorkbenchProjectContext>
        </SketchBoardsContext>
      </I18nextProvider>
    )
  }
  const { rerender } = render(view('alpha'))
  return { boards, choose: (project: string | null) => rerender(view(project)) }
}

test('draws before commit, cancels a draft, and keeps projects separate across remounts', () => {
  const { boards, choose } = setup()
  const canvas = () => screen.getByRole('group', { name: 'Sketch board' })
  function key(value: string) {
    fireEvent.keyDown(canvas(), { key: value })
  }
  key('Enter')
  key('ArrowDown')
  expect(canvas().querySelector('polyline')).not.toBeNull()
  expect(boards.get('alpha')).toEqual([])
  key('Escape')
  expect(canvas().querySelector('polyline')).toBeNull()
  key('Enter')
  key('ArrowRight')
  key('Enter')
  const alpha = canvas().querySelector('polyline')?.getAttribute('points')
  expect(alpha).toBeTruthy()

  choose('beta')
  expect(canvas().querySelector('polyline')).toBeNull()
  key('Enter')
  key('ArrowUp')
  key('Enter')
  expect(canvas().querySelector('polyline')?.getAttribute('points')).not.toBe(alpha)
  choose('alpha')
  expect(canvas().querySelector('polyline')?.getAttribute('points')).toBe(alpha)
})

test('undo and confirmation only change the current board', async () => {
  const { boards } = setup()
  act(() => {
    boards.add('alpha', [{ x: 1, y: 2 }])
    boards.add('alpha', [{ x: 3, y: 4 }])
    boards.add('beta', [{ x: 5, y: 6 }])
  })
  await userEvent.click(screen.getByRole('button', { name: 'Undo stroke' }))
  expect(boards.get('alpha')).toHaveLength(1)
  const trigger = screen.getByRole('button', { name: 'Clear board…' })
  await userEvent.click(trigger)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
  await userEvent.keyboard('{Escape}')
  expect(document.activeElement).toBe(trigger)
  expect(boards.get('alpha')).toHaveLength(1)
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(boards.get('alpha')).toHaveLength(1)
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('button', { name: 'Clear all strokes' }))
  expect(boards.get('alpha')).toEqual([])
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Sketch board' }))
  expect(boards.get('beta')).toHaveLength(1)
})

test('captures the primary pointer, shows its draft, and ignores a second pointer', () => {
  const { boards } = setup()
  const canvas = screen.getByRole('group', { name: 'Sketch board' })
  let captured: number | null = null
  Object.assign(canvas, {
    setPointerCapture(pointerId: number) {
      captured = pointerId
    },
    hasPointerCapture(pointerId: number) {
      return captured === pointerId
    },
    releasePointerCapture() {
      captured = null
    },
    getBoundingClientRect() {
      return new DOMRect(0, 0, 600, 400)
    },
  })
  fireEvent.pointerDown(canvas, {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 10,
    clientY: 10,
  })
  fireEvent.pointerMove(canvas, { pointerId: 1, isPrimary: true, clientX: 20, clientY: 15 })
  expect(canvas.querySelector('polyline')?.getAttribute('points')).toBe('20,20 40,30')
  fireEvent.pointerUp(canvas, { pointerId: 2, isPrimary: false, clientX: 500, clientY: 300 })
  expect(captured).toBe(1)
  expect(boards.get('alpha')).toHaveLength(0)
  fireEvent.pointerUp(canvas, { pointerId: 1, isPrimary: true, clientX: 30, clientY: 20 })
  expect(captured).toBeNull()
  expect(boards.get('alpha')).toEqual([
    [
      { x: 20, y: 20 },
      { x: 40, y: 30 },
      { x: 60, y: 40 },
    ],
  ])
  fireEvent.pointerDown(canvas, {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 30,
    clientY: 30,
  })
  fireEvent.pointerCancel(canvas, { pointerId: 1, isPrimary: true })
  expect(captured).toBeNull()
  expect(boards.get('alpha')).toHaveLength(1)
  fireEvent.pointerDown(canvas, {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 30,
    clientY: 30,
  })
  fireEvent.lostPointerCapture(canvas, { pointerId: 2, isPrimary: false })
  expect(captured).toBe(1)
  captured = null
  fireEvent.lostPointerCapture(canvas, { pointerId: 1, isPrimary: true })
  expect(boards.get('alpha')).toHaveLength(1)
})
