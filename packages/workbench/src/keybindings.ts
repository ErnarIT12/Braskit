export type Platform = 'mac' | 'windows' | 'linux'
/** A key in lower case ('p', '1', 'f6', 'arrowup') with its modifiers. */
export type KeyChord = { key: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }
export type KeyEventLike = {
  key: string
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
  isComposing?: boolean
  getModifierState?(key: string): boolean
}
export type KeybindingDef = { command: string; key: string; when?: 'global' | 'not-editable' }

type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta'

const MODIFIERS: ReadonlyArray<[Modifier, string]> = [
  ['ctrl', 'Ctrl'],
  ['alt', 'Alt'],
  ['shift', 'Shift'],
  ['meta', 'Meta'],
]
const MAC_SYMBOLS: ReadonlyArray<[Modifier, string]> = [
  ['ctrl', '⌃'],
  ['alt', '⌥'],
  ['meta', '⌘'],
  ['shift', '⇧'],
]
const ARROWS = new Map([
  ['arrowup', '↑'],
  ['arrowdown', '↓'],
  ['arrowleft', '←'],
  ['arrowright', '→'],
])
/** Values of event.key that never complete a chord. */
const NOT_A_KEY = new Set([
  'shift',
  'control',
  'alt',
  'altgraph',
  'meta',
  'os',
  'super',
  'hyper',
  'fn',
  'fnlock',
  'capslock',
  'numlock',
  'scrolllock',
  'symbol',
  'process',
])

/** Reads text such as 'Mod+Shift+P', where Mod is Meta on mac and Ctrl elsewhere. */
export function parseChord(text: string, platform: Platform): KeyChord | null {
  const parts = text.split('+')
  // The plus key itself leaves two empty parts behind.
  if (text === '+' || text.endsWith('++')) parts.splice(-2, 2, '+')
  const key = parts.pop()?.toLowerCase() ?? ''
  if (!/^(?:\S|[a-z0-9]+)$/.test(key)) return null
  if (key === 'mod' || NOT_A_KEY.has(key) || MODIFIERS.some(([name]) => name === key)) return null

  const chord: KeyChord = { key, ctrl: false, alt: false, shift: false, meta: false }
  for (const part of parts) {
    const lower = part.toLowerCase()
    const name = lower === 'mod' ? (platform === 'mac' ? 'meta' : 'ctrl') : lower
    const modifier = MODIFIERS.find(([candidate]) => candidate === name)?.[0]
    if (!modifier || chord[modifier]) return null
    chord[modifier] = true
  }
  return chord
}

const capitalize = (key: string) => key.charAt(0).toUpperCase() + key.slice(1)

/** The text shown to the user. */
export function formatChord(chord: KeyChord, platform: Platform): string {
  const key = ARROWS.get(chord.key) ?? capitalize(chord.key)
  if (platform === 'mac') {
    const symbols = MAC_SYMBOLS.filter(([name]) => chord[name]).map(([, symbol]) => symbol)
    return symbols.join('') + key
  }
  const names = MODIFIERS.filter(([name]) => chord[name]).map(([name, label]) =>
    name === 'meta' ? (platform === 'windows' ? 'Win' : 'Super') : label,
  )
  return [...names, key].join('+')
}

/** The stored form: it names every modifier, so it parses the same on every platform. */
export function serializeChord(chord: KeyChord): string {
  const names = MODIFIERS.filter(([name]) => chord[name]).map(([, label]) => label)
  return [...names, capitalize(chord.key)].join('+')
}

/**
 * Letters and digits come from the physical key, so shortcuts work on any keyboard layout.
 * AltGr never forms a chord: Windows reports it as Ctrl+Alt while the user types a character.
 */
export function chordFromEvent(event: KeyEventLike): KeyChord | null {
  if (event.isComposing || event.getModifierState?.('AltGraph')) return null
  if (event.code.startsWith('Numpad') || NOT_A_KEY.has(event.key.toLowerCase())) return null
  const physical = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code)
  const key = (physical?.[1] ?? physical?.[2] ?? event.key).toLowerCase()
  if (!key || key === 'dead' || key === 'unidentified') return null
  return {
    key: key === ' ' ? 'space' : key,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
    meta: event.metaKey,
  }
}

/** A null key removes the shortcut of the command. */
export type KeybindingOverride = { command: string; key: string | null }
type Scope = NonNullable<KeybindingDef['when']>
export type ResolvedBinding = { command: string; chord: KeyChord; when: Scope }

/**
 * Overrides come first in the result, so they win over a default that uses the same chord.
 * An override that is not a chord leaves the defaults of its command in place.
 */
export function resolveKeybindings(
  defaults: readonly KeybindingDef[],
  overrides: readonly KeybindingOverride[],
  platform: Platform,
): {
  bindings: ResolvedBinding[]
  conflicts: Array<{ chord: string; commands: string[] }>
  invalid: string[]
} {
  const bindings: ResolvedBinding[] = []
  const invalid: string[] = []
  const commandsByChord = new Map<string, Set<string>>()
  function bind(command: string, text: string, when: Scope): boolean {
    const chord = parseChord(text, platform)
    if (!chord) {
      invalid.push(text)
      return false
    }
    const stored = serializeChord(chord)
    const commands = commandsByChord.get(stored) ?? new Set<string>()
    if (!commands.has(command)) bindings.push({ command, chord, when })
    commandsByChord.set(stored, commands.add(command))
    return true
  }

  const overridden = new Set<string>()
  const latest = new Map(overrides.map((override) => [override.command, override.key]))
  for (const [command, key] of latest) {
    const when = defaults.find((def) => def.command === command)?.when ?? 'not-editable'
    if (key === null || bind(command, key, when)) overridden.add(command)
  }
  for (const def of defaults)
    if (!overridden.has(def.command)) bind(def.command, def.key, def.when ?? 'not-editable')

  const conflicts = [...commandsByChord]
    .filter(([, commands]) => commands.size > 1)
    .map(([chord, commands]) => ({ chord, commands: [...commands] }))
  return { bindings, conflicts, invalid }
}

export function matchBinding(
  event: KeyEventLike,
  bindings: readonly ResolvedBinding[],
  context: { editable: boolean },
): ResolvedBinding | null {
  const pressed = chordFromEvent(event)
  if (!pressed) return null
  const stored = serializeChord(pressed)
  const match = bindings.find(
    (binding) =>
      (!context.editable || binding.when === 'global') && serializeChord(binding.chord) === stored,
  )
  return match ?? null
}
