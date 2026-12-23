import { equal } from 'node:assert/strict'
import { test } from 'vitest'
import { authorizedTerminalDocument } from './terminal-document.ts'

test('queued old-document invoke cannot open a picker even if Chrome reuses the sender frame', () => {
  const contents = {}
  const frame = {}
  const first = {
    contents,
    frame,
    mainFrame: frame,
    documentEpoch: {},
    focused: true,
    url: 'braskit://app/index.html',
    nonce: '11111111-1111-4111-8111-111111111111',
  }
  const reloaded = { ...first, documentEpoch: {}, nonce: '22222222-2222-4222-8222-222222222222' }
  equal(authorizedTerminalDocument(first, contents, frame, first.nonce), first)
  equal(authorizedTerminalDocument(undefined, contents, frame, first.nonce), undefined)
  equal(authorizedTerminalDocument(reloaded, contents, frame, first.nonce), undefined)
  equal(authorizedTerminalDocument(reloaded, contents, {}, reloaded.nonce), undefined)
  equal(authorizedTerminalDocument(reloaded, contents, frame, reloaded.nonce), reloaded)
})
