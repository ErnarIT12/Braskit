// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { resolveKeybindings } from '../keybindings.ts'
import { asDockviewApi, FakeDockview, trackListeners } from '../../test/fake-dockview.ts'
import { builtinKeybindings } from './builtin-commands.ts'
import { useKeybindings, useWindowDocuments } from './use-keybindings.ts'

const { bindings } = resolveKeybindings(builtinKeybindings, [], 'windows')
// U+0417, the letter on the P key of a Russian layout. Built from its code point because the
// formatter rewrites escapes in string literals into the letter itself.
const CYRILLIC_ZE = String.fromCodePoint(0x417)

let tracker: ReturnType<typeof trackListeners>
beforeEach(() => {
  tracker = trackListeners([document], ['keydown'])
})
afterEach(() => {
  cleanup()
  expect(tracker.active()).toBe(0)
  tracker.restore()
})

function Harness(props: { documents: readonly Document[]; run(command: string): boolean }) {
  useKeybindings(props.documents, bindings, props.run)
  return (
    <>
      <input aria-label="field" />
      <button>plain</button>
      <div contentEditable suppressContentEditableWarning data-testid="rich" />
    </>
  )
}

const keydown = (init: KeyboardEventInit) =>
  new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })

test('Ctrl+Shift+P opens the palette on a Russian layout, where the key types a Cyrillic letter', () => {
  const run = vi.fn(() => true)
  const view = render(<Harness documents={[document]} run={run} />)
  // The key types a Cyrillic letter there, but its physical code is still KeyP.
  const event = keydown({ key: CYRILLIC_ZE, code: 'KeyP', ctrlKey: true, shiftKey: true })
  view.getByRole('button').dispatchEvent(event)
  expect(run).toHaveBeenCalledWith('workbench.palette')
  expect(event.defaultPrevented).toBe(true)
})

test('a preset shortcut is ignored in a text field and applies outside it', () => {
  const run = vi.fn(() => true)
  const view = render(<Harness documents={[document]} run={run} />)
  const chord = { key: '1', code: 'Digit1', ctrlKey: true, altKey: true }

  const inField = keydown(chord)
  view.getByLabelText('field').dispatchEvent(inField)
  const inRich = keydown(chord)
  view.getByTestId('rich').dispatchEvent(inRich)
  expect(run).not.toHaveBeenCalled()
  expect(inField.defaultPrevented).toBe(false)

  view.getByRole('button').dispatchEvent(keydown(chord))
  expect(run).toHaveBeenCalledWith('workbench.applyPreset.1')
})

test('a global shortcut still works in a text field', () => {
  const run = vi.fn(() => true)
  const view = render(<Harness documents={[document]} run={run} />)
  view.getByLabelText('field').dispatchEvent(keydown({ key: 'k', code: 'KeyK', ctrlKey: true }))
  expect(run).toHaveBeenCalledWith('workbench.palette')
})

test('AltGr never triggers a shortcut', () => {
  const run = vi.fn(() => true)
  const view = render(<Harness documents={[document]} run={run} />)
  // On Windows, AltGr is reported as Ctrl+Alt while the user types a character.
  const event = keydown({
    key: '|',
    code: 'Digit1',
    ctrlKey: true,
    altKey: true,
    modifierAltGraph: true,
  })
  view.getByRole('button').dispatchEvent(event)
  expect(run).not.toHaveBeenCalled()
  expect(event.defaultPrevented).toBe(false)
})

test('a command that is not available leaves the key to the page', () => {
  const run = vi.fn(() => false)
  const view = render(<Harness documents={[document]} run={run} />)
  const event = keydown({ key: 'F6', code: 'F6' })
  view.getByRole('button').dispatchEvent(event)
  expect(run).toHaveBeenCalledWith('workbench.focusNextGroup')
  expect(event.defaultPrevented).toBe(false)
})

test('an event that something else already handled is not handled again', () => {
  const run = vi.fn(() => true)
  const view = render(<Harness documents={[document]} run={run} />)
  const event = keydown({ key: 'F6', code: 'F6' })
  event.preventDefault()
  view.getByRole('button').dispatchEvent(event)
  expect(run).not.toHaveBeenCalled()
})

test('a second document is listened to until it is dropped from the list', () => {
  const second = document.implementation.createHTMLDocument('popout')
  const secondListeners = trackListeners([second], ['keydown'])
  const run = vi.fn(() => true)
  const view = render(<Harness documents={[document, second]} run={run} />)

  second.body.dispatchEvent(keydown({ key: 'k', code: 'KeyK', ctrlKey: true }))
  expect(run).toHaveBeenCalledTimes(1)

  view.rerender(<Harness documents={[document]} run={run} />)
  second.body.dispatchEvent(keydown({ key: 'k', code: 'KeyK', ctrlKey: true }))
  expect(run).toHaveBeenCalledTimes(1)
  expect(secondListeners.active()).toBe(0)
  secondListeners.restore()
})

test('the list of documents follows the popout windows of the dockview', () => {
  const fake = new FakeDockview()
  fake.addPanel({ id: 'a', component: 'x' })
  const popoutDocument = document.implementation.createHTMLDocument('popout')
  const { result, unmount } = renderHook(() => useWindowDocuments(asDockviewApi(fake)))
  expect(result.current).toEqual([document])

  let popout!: ReturnType<FakeDockview['openPopout']>
  act(() => {
    popout = fake.openPopout(popoutDocument)
  })
  expect(result.current).toEqual([document, popoutDocument])

  act(() => fake.closePopout(popout))
  expect(result.current).toEqual([document])

  unmount()
  expect(fake.subscriptions()).toBe(0)
})

test('a popout that was already open when the hook mounts is included', () => {
  const fake = new FakeDockview()
  fake.addPanel({ id: 'a', component: 'x' })
  const popoutDocument = document.implementation.createHTMLDocument('popout')
  fake.openPopout(popoutDocument)
  const { result } = renderHook(() => useWindowDocuments(asDockviewApi(fake)))
  expect(result.current).toEqual([document, popoutDocument])
})

test('without a dockview the only window is the main one', () => {
  const { result } = renderHook(() => useWindowDocuments(null))
  expect(result.current).toEqual([document])
})

test('a preset shortcut typed into a field inside a shadow root is ignored', () => {
  const run = vi.fn(() => true)
  render(<Harness documents={[document]} run={run} />)
  const host = document.body.appendChild(document.createElement('div'))
  const input = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('input'))
  const chord = { key: '1', code: 'Digit1', ctrlKey: true, altKey: true, composed: true }

  // Seen from the document, the target of this event is the host, not the input.
  const event = keydown(chord)
  input.dispatchEvent(event)
  expect(run).not.toHaveBeenCalled()
  expect(event.defaultPrevented).toBe(false)

  // A global shortcut still works there.
  input.dispatchEvent(keydown({ key: 'k', code: 'KeyK', ctrlKey: true, composed: true }))
  expect(run).toHaveBeenCalledWith('workbench.palette')
  host.remove()
})
