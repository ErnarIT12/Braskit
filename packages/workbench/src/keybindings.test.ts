import { describe, expect, test } from 'vitest'
import {
  chordFromEvent,
  formatChord,
  matchBinding,
  parseChord,
  resolveKeybindings,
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

describe('resolveKeybindings', () => {
  const defaults = [
    { command: 'palette', key: 'Mod+K', when: 'global' as const },
    { command: 'palette', key: 'Mod+Shift+P', when: 'global' as const },
    { command: 'save', key: 'Mod+S' },
  ]

  test('applies the platform and the default scope', () => {
    expect(resolveKeybindings(defaults, [], 'windows')).toEqual({
      bindings: [
        { command: 'palette', chord: chord('k', 'ctrl'), when: 'global' },
        { command: 'palette', chord: chord('p', 'ctrl', 'shift'), when: 'global' },
        { command: 'save', chord: chord('s', 'ctrl'), when: 'not-editable' },
      ],
      conflicts: [],
      invalid: [],
    })
  })

  test('replaces every default of a command and keeps its scope', () => {
    const { bindings } = resolveKeybindings(
      defaults,
      [{ command: 'palette', key: 'F1' }],
      'windows',
    )
    expect(bindings.filter((binding) => binding.command === 'palette')).toEqual([
      { command: 'palette', chord: chord('f1'), when: 'global' },
    ])
  })

  test('removes the chords of a command overridden with null', () => {
    const { bindings } = resolveKeybindings(
      defaults,
      [{ command: 'palette', key: null }],
      'windows',
    )
    expect(bindings.map((binding) => binding.command)).toEqual(['save'])
  })

  test('applies only the last override of a command', () => {
    const { bindings } = resolveKeybindings(
      defaults,
      [
        { command: 'save', key: 'F2' },
        { command: 'save', key: 'F3' },
      ],
      'windows',
    )
    expect(bindings.filter((binding) => binding.command === 'save')).toEqual([
      { command: 'save', chord: chord('f3'), when: 'not-editable' },
    ])
  })

  test('binds a command that has no default outside text fields', () => {
    const { bindings } = resolveKeybindings([], [{ command: 'reset', key: 'F4' }], 'linux')
    expect(bindings).toEqual([{ command: 'reset', chord: chord('f4'), when: 'not-editable' }])
  })

  test('reports commands that share a chord and lets the override win', () => {
    const result = resolveKeybindings(defaults, [{ command: 'reset', key: 'Ctrl+S' }], 'windows')
    expect(result.conflicts).toEqual([{ chord: 'Ctrl+S', commands: ['reset', 'save'] }])
    const event = press({ key: 's', code: 'KeyS', ctrlKey: true })
    expect(matchBinding(event, result.bindings, { editable: false })?.command).toBe('reset')
  })

  test('does not report a command that repeats its own chord', () => {
    const result = resolveKeybindings(
      [
        { command: 'save', key: 'Mod+S' },
        { command: 'save', key: 'Ctrl+S' },
      ],
      [],
      'windows',
    )
    expect(result.bindings).toHaveLength(1)
    expect(result.conflicts).toEqual([])
  })

  test('reports text that is not a chord', () => {
    const result = resolveKeybindings([{ command: 'save', key: 'Ctrl+' }], [], 'windows')
    expect(result).toEqual({ bindings: [], conflicts: [], invalid: ['Ctrl+'] })
  })

  test('keeps the defaults when an override is not a chord', () => {
    const result = resolveKeybindings(defaults, [{ command: 'save', key: 'Ctrl+' }], 'windows')
    expect(result.invalid).toEqual(['Ctrl+'])
    expect(result.bindings.filter((binding) => binding.command === 'save')).toHaveLength(1)
  })
})

describe('matchBinding', () => {
  const { bindings } = resolveKeybindings(
    [
      { command: 'palette', key: 'Mod+Shift+P', when: 'global' },
      { command: 'preset', key: 'Ctrl+Alt+1' },
    ],
    [],
    'windows',
  )
  const palette = press({ key: '\u0417', code: 'KeyP', ctrlKey: true, shiftKey: true })
  const preset = press({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true })

  test('fires only global bindings in a text field', () => {
    expect(matchBinding(preset, bindings, { editable: false })?.command).toBe('preset')
    expect(matchBinding(preset, bindings, { editable: true })).toBeNull()
    expect(matchBinding(palette, bindings, { editable: true })?.command).toBe('palette')
  })

  test('requires exactly the same modifiers', () => {
    expect(matchBinding({ ...preset, shiftKey: true }, bindings, { editable: false })).toBeNull()
    expect(matchBinding({ ...preset, ctrlKey: false }, bindings, { editable: false })).toBeNull()
  })

  test('leaves AltGr to the keyboard layout', () => {
    const altGr = { ...preset, getModifierState: () => true }
    expect(matchBinding(altGr, bindings, { editable: false })).toBeNull()
  })
})

describe('parseChord with a modifier as the key', () => {
  test.each(['Control', 'Shift', 'AltGraph', 'CapsLock', 'Ctrl+Meta'])(
    'rejects %s on every platform',
    (text) => {
      for (const platform of ['mac', 'windows', 'linux'] as const)
        expect(parseChord(text, platform)).toBeNull()
    },
  )
})
