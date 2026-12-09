import { RpcCallError } from '@braskit/client-core'
import { ProjectRejection } from '@braskit/contracts'
import { createI18n } from '@braskit/i18n'
import { expect, test } from 'vitest'
import { projectErrorKey } from './errors.ts'

const rejected = (reason: unknown) => new RpcCallError('rejected', 'Rejected', { reason })

test.each(ProjectRejection.options)('%s has its own message in both languages', (reason) => {
  const key = projectErrorKey(rejected(reason))
  expect(key).toBe(`projects.errors.${reason}`)
  const english = createI18n('en')
  const russian = createI18n('ru')
  for (const i18n of [english, russian]) {
    expect(typeof i18n.getResource(i18n.language, 'translation', key)).toBe('string')
  }
  // Not the English text left in the Russian file.
  expect(russian.t(key)).not.toBe(english.t(key))
  expect(english.t(key)).not.toBe(english.t('projects.errors.unknown'))
})

test('every rejection of the domain is told apart', () => {
  const keys = ProjectRejection.options.map((reason) => projectErrorKey(rejected(reason)))
  expect(new Set(keys).size).toBe(ProjectRejection.options.length)
})

test.each([
  ['a reason that is not known', rejected('something_new')],
  ['a reason that is not text', rejected(7)],
  ['a rejection without data', new RpcCallError('rejected', 'Rejected')],
  [
    'another kind of failure',
    new RpcCallError('internal', 'Internal error', { reason: 'not_found' }),
  ],
  ['an error that is not from a call', new Error('boom')],
  ['something that is not an error', 'not_found'],
])('%s is the unknown error', (_label, error) => {
  expect(projectErrorKey(error)).toBe('projects.errors.unknown')
})
