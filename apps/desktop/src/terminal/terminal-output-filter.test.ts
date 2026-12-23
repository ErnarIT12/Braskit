import { equal } from 'node:assert/strict'
import { test } from 'vitest'
import { createOutputFilter } from './terminal-output-filter.ts'

test('keeps printable output, SGR and display-only cursor controls', () => {
  const filter = createOutputFilter()
  equal(filter.push('a\x1b[31mred\x1b[0m\x1b[2D b\r\n'), 'a\x1b[31mred\x1b[0m\x1b[2D b\r\n')
  equal(filter.push('\x1b[?1049h\x1b[?25l'), '\x1b[?1049h\x1b[?25l')
})

test('does not pass OSC link, clipboard or title, device status, or window query', () => {
  const filter = createOutputFilter()
  equal(filter.push('safe\x1b]8;;https://example.com\x07text\x1b]52;c;hidden\x1b\\'), 'safetext')
  equal(filter.push('\x1b]0;secret\x07\x1b[6n\x1b[18t\x1b[c\x1b[?2004hvisible'), 'visible')
})

test('holds bounded state across fragmented DCS and oversized CSI', () => {
  const filter = createOutputFilter()
  equal(filter.push('a\x1b'), 'a')
  equal(filter.push('P' + 'x'.repeat(200_000) + '\x1b'), '')
  equal(filter.push('\\b\x1b[' + '5'.repeat(100_000)), 'b')
  equal(filter.push('mc\x1b['), 'c')
  equal(filter.push('31m\u009dhidden\u009c!'), '\x1b[31m!')
})
