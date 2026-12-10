import { expect, test } from 'vitest'
import { type AbortSignalLike, type ProviderAdapter, ProviderError } from './types.ts'

test('a provider error carries its code and whether to retry', () => {
  const error = new ProviderError('session_busy', 'A turn is running', true)
  expect(error).toBeInstanceOf(Error)
  expect(error).toMatchObject({
    name: 'ProviderError',
    code: 'session_busy',
    message: 'A turn is running',
    retryable: true,
  })
})

// The two tests below are checked by `typecheck`: a `@ts-expect-error` without an error
// under it fails the build.
type Calls = Pick<ProviderAdapter, 'probe' | 'listModels'>
type RicherSignal = AbortSignalLike & { throwIfAborted(): void }

test('an adapter takes the signal this package describes', () => {
  const literal: Calls = {
    probe: (signal: AbortSignalLike) => Promise.reject(new Error(String(signal.aborted))),
    listModels: (signal: AbortSignalLike) => Promise.resolve(signal.aborted ? [] : []),
  }
  class Adapter implements Calls {
    probe(signal: AbortSignalLike) {
      return literal.probe(signal)
    }
    listModels(signal: AbortSignalLike) {
      return literal.listModels(signal)
    }
  }
  expect(Object.keys(literal)).toEqual(['probe', 'listModels'])
  expect(new Adapter()).toBeInstanceOf(Adapter)
})

test('an adapter or a signal cannot ask for more than the other side gives', () => {
  const probe = (signal: RicherSignal) => Promise.reject(new Error(String(signal.aborted)))
  const listModels = (signal: RicherSignal) => Promise.resolve(signal.aborted ? [] : [])
  // @ts-expect-error probe is given an AbortSignalLike and nothing more
  const probing: Calls['probe'] = probe
  // @ts-expect-error listModels is given an AbortSignalLike and nothing more
  const listing: Calls['listModels'] = listModels

  type Listener = (() => void) & { priority: number }
  const add = (type: 'abort', listener: Listener) => String(type) + listener.priority
  // @ts-expect-error the package gives a plain function as a listener
  const adding: AbortSignalLike['addEventListener'] = add
  // @ts-expect-error the package removes a plain function
  const removing: AbortSignalLike['removeEventListener'] = add

  expect([probing, listing, adding, removing]).toHaveLength(4)
})
