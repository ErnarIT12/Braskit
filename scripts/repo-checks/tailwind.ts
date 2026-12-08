import type { TextFile, Violation } from './workspace.ts'

const SCOPE = /^(?:apps\/web\/src|packages\/(?:ui|workbench)\/src)\/.*\.tsx?$/
/** A utility name, followed by a value in brackets or parentheses if it has one. */
const UTILITY = /^[a-z][a-z0-9.-]*?(?:-(\[.*\]|\(.*\)))?$/
const ARBITRARY_PROPERTY = /^\[(?:--[\w-]+|[a-z][a-z0-9-]*):[^\]]+\](?:\/\S+)?$/
const VARIABLE = /^var\(--[\w-]+\)$/
/** What may stand in parentheses: a variable with an optional type hint and no fallback. */
const SHORTHAND = /^(?:[a-z][a-z-]*:)?--[\w-]+$/

const comment = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y
const quoted = /(["'])(?:\\[\s\S]|(?!\1)[^\\\r\n])*\1/y
const regularExpression = /\/(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^/\\[\r\n])+\//y
// A slash here cannot be a division, so it opens a regular expression.
// A closing brace is left out: in JSX it often comes before the slash of "/>".
const beforeRegularExpression = /(?:^|[(,=:[!&|?;+{]|=>|\b(?:return|case|throw|else))\s*$/

type Literal = { text: string; offset: number }

/** The text of every string literal and of every static part of a template literal. */
function stringLiterals(source: string): Literal[] {
  const literals: Literal[] = []
  let position = 0
  const take = (pattern: RegExp) => {
    pattern.lastIndex = position
    return pattern.exec(source)?.[0]
  }
  // Comments and regular expressions are consumed so that quotes in them open nothing.
  function slash() {
    const before = source.slice(Math.max(0, position - 20), position)
    const skipped =
      take(comment) ?? (beforeRegularExpression.test(before) ? take(regularExpression) : undefined)
    position += skipped?.length ?? 1
  }
  function quote() {
    // An apostrophe right after a letter is JSX text, not the start of a string.
    const string = /\w/.test(source[position - 1] ?? '') ? undefined : take(quoted)
    if (string) literals.push({ text: string.slice(1, -1), offset: position + 1 })
    position += string?.length ?? 1
  }
  function template() {
    let start = ++position
    const flush = () => literals.push({ text: source.slice(start, position), offset: start })
    while (position < source.length) {
      if (source[position] === '\\') position += 2
      else if (source[position] === '`') {
        flush()
        position++
        return
      } else if (source.startsWith('${', position)) {
        flush()
        position += 2
        code(true)
        start = position
      } else position++
    }
  }
  function code(inTemplate: boolean) {
    let depth = 0
    while (position < source.length) {
      const char = source[position]
      if (char === '/') slash()
      else if (char === '"' || char === "'") quote()
      else if (char === '`') template()
      else {
        position++
        if (char === '{') depth++
        else if (char === '}') {
          if (inTemplate && depth === 0) return
          depth--
        }
      }
    }
  }
  code(false)
  return literals
}

/** The position of the last separator that is outside brackets and parentheses, or -1. */
function lastOutside(token: string, separator: ':' | '/'): number {
  let depth = 0
  let last = -1
  for (let index = 0; index < token.length; index++) {
    const char = token[index]
    if (char === '[' || char === '(') depth++
    else if (char === ']' || char === ')') depth--
    else if (char === separator && depth === 0) last = index
  }
  return last
}

/** Whether a value or modifier is free of literals: plain, or nothing but a variable. */
function allowed(part: string): boolean {
  if (part.startsWith('[')) return VARIABLE.test(part.slice(1, -1))
  if (part.startsWith('(')) return SHORTHAND.test(part.slice(1, -1))
  return true
}

function arbitraryKind(utility: string): 'value' | 'modifier' | 'property' | undefined {
  // The important mark and the minus of a negative value do not change what follows.
  const bare = utility.replace(/^!?-?|!$/g, '')
  if (ARBITRARY_PROPERTY.test(bare)) return 'property'
  const slash = lastOutside(bare, '/')
  const match = UTILITY.exec(slash < 0 ? bare : bare.slice(0, slash))
  if (!match) return undefined
  if (match[1] && !allowed(match[1])) return 'value'
  if (slash >= 0 && !allowed(bare.slice(slash + 1))) return 'modifier'
  return undefined
}

export function checkTailwind(files: TextFile[]): Violation[] {
  const violations: Violation[] = []
  for (const { path, text } of files) {
    if (!SCOPE.test(path)) continue
    for (const literal of stringLiterals(text))
      for (const match of literal.text.matchAll(/\S+/g)) {
        // Variants such as "hover:" select a state, so only the utility after them counts.
        const kind = arbitraryKind(match[0].slice(lastOutside(match[0], ':') + 1))
        if (!kind) continue
        violations.push({
          check: 'tailwind',
          file: path,
          line: text.slice(0, literal.offset + match.index).split('\n').length,
          message: `arbitrary Tailwind ${kind} "${match[0]}"; use a scale utility or var(--name)`,
        })
      }
  }
  return violations
}
