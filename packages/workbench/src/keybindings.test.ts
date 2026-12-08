import { describe, expect, test } from 'vitest'
import {
  chordFromEvent,
  formatChord,
  parseChord,
  serializeChord,
  type KeyChord,
  type KeyEventLike,
  type Platform,
} from './keybindings.ts'

const chord = (key: string, ...modifiers: Array<'ctrl' | 'alt' | 'shift' | 'meta'>): KeyChord => ({
  key,
  ctrl: modifiers.includes('ctrl'),
  alt: modifiers.includes('alt'),
  shift: modifiers.includes('shift'),
  meta: modifiers.includes('meta'),
})
const press = (event: Partial<KeyEventLike> & { key: string; code: string }): KeyEventLike => ({
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...event,
})

describe('parseChord', () => {
  test('maps Mod to the primary modifier of the platform', () => {
    expect(parseChord('Mod+Shift+P', 'mac')).toEqual(chord('p', 'meta', 'shift'))
    expect(parseChord('Mod+Shift+P', 'windows')).toEqual(chord('p', 'ctrl', 'shift'))
    expect(parseChord('Mod+Shift+P', 'linux')).toEqual(chord('p', 'ctrl', 'shift'))
  })

  test.each([
    ['Ctrl+Alt+1', chord('1', 'ctrl', 'alt')],
    ['F6', chord('f6')],
    ['Shift+F6', chord('f6', 'shift')],
    ['Escape', chord('escape')],
    ['Ctrl++', chord('+', 'ctrl')],
  ])('parses %s', (text, expected) => {
    expect(parseChord(text, 'windows')).toEqual(expected)
  })

  test.each(['', 'Ctrl+', 'Ctrl+Ctrl+P', 'Mod+Ctrl+P', 'Shift', 'Hyper+P', 'Ctrl+ P'])(
    'rejects %j',
    (text) => {
      expect(parseChord(text, 'windows')).toBeNull()
    },
  )
})

describe('formatChord', () => {
  test('uses symbols on mac and names elsewhere', () => {
    expect(formatChord(chord('p', 'meta', 'shift'), 'mac')).toBe('⌘⇧P')
    expect(formatChord(chord('p', 'ctrl', 'shift'), 'windows')).toBe('Ctrl+Shift+P')
    expect(formatChord(chord('f6', 'shift'), 'linux')).toBe('Shift+F6')
    expect(formatChord(chord('arrowup', 'alt'), 'windows')).toBe('Alt+↑')
    expect(formatChord(chord('k', 'meta'), 'windows')).toBe('Win+K')
  })
})

describe('serializeChord', () => {
  test('writes explicit modifiers in a fixed order', () => {
    expect(serializeChord(chord('p', 'shift', 'ctrl'))).toBe('Ctrl+Shift+P')
    expect(serializeChord(chord('k', 'meta', 'shift', 'alt', 'ctrl'))).toBe('Ctrl+Alt+Shift+Meta+K')
  })

  const platforms: Platform[] = ['mac', 'windows', 'linux']
  const chords = [
    chord('p', 'ctrl', 'shift'),
    chord('k', 'meta'),
    chord('f6', 'shift'),
    chord('arrowup', 'alt'),
    chord('escape'),
    chord('+', 'ctrl'),
    chord('space', 'ctrl'),
  ]
  test.each(platforms)('round-trips through parseChord on %s', (platform) => {
    for (const original of chords)
      expect(parseChord(serializeChord(original), platform)).toEqual(original)
  })
})

describe('chordFromEvent', () => {
  test('reads letters from the physical key on a Russian layout', () => {
    const event = press({ key: '\u0417', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(chordFromEvent(event)).toEqual(chord('p', 'ctrl', 'shift'))
  })

  test('reads digits from the physical key', () => {
    expect(chordFromEvent(press({ key: '!', code: 'Digit1', shiftKey: true }))).toEqual(
      chord('1', 'shift'),
    )
  })

  test('reads a physical digit even when the layout makes it a dead key', () => {
    expect(chordFromEvent(press({ key: 'Dead', code: 'Digit6', shiftKey: true }))).toEqual(
      chord('6', 'shift'),
    )
  })

  test.each([
    ['F6', 'F6', 'f6'],
    ['ArrowUp', 'ArrowUp', 'arrowup'],
    ['Escape', 'Escape', 'escape'],
    [' ', 'Space', 'space'],
  ])('reads %j from event.key', (key, code, expected) => {
    expect(chordFromEvent(press({ key, code }))).toEqual(chord(expected))
  })

  test('ignores AltGr, which Windows reports as Ctrl+Alt', () => {
    const event = press({
      key: '{',
      code: 'Digit7',
      ctrlKey: true,
      altKey: true,
      getModifierState: (name) => name === 'AltGraph',
    })
    expect(chordFromEvent(event)).toBeNull()
  })

  test.each([
    press({ key: 'a', code: 'KeyA', isComposing: true }),
    press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }),
    press({ key: 'Control', code: 'ControlRight', ctrlKey: true }),
    press({ key: 'AltGraph', code: 'AltRight' }),
    press({ key: '1', code: 'Numpad1' }),
    press({ key: 'Enter', code: 'NumpadEnter' }),
    press({ key: 'Dead', code: 'Quote' }),
    press({ key: 'Unidentified', code: '' }),
  ])('returns null for $key ($code)', (event) => {
    expect(chordFromEvent(event)).toBeNull()
  })
})
