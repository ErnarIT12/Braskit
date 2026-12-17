import { join } from 'node:path'
import { expect, test } from 'vitest'
import { packagedLayout, packagedServerEnv } from './packaged.ts'

test('packaged server and UI paths are relative to the app resources', () => {
  const root = join('stage with spaces', 'resources')
  expect(packagedLayout(root)).toEqual({
    nodePath: join(root, 'runtime', 'node.exe'),
    entry: join(root, 'server', 'main.mjs'),
    web: join(root, 'web'),
  })
})

test('packaged server ignores startup overrides and does not inherit the executable search path', () => {
  expect(
    packagedServerEnv({
      SystemRoot: 'windows',
      USERPROFILE: 'user',
      Path: 'ambient paths',
      node_options: '--require outside.cjs',
      NODE_PATH: 'ambient modules',
      BRASKIT_NODE: 'outside.exe',
      BRASKIT_HOME: 'dev override',
      BRASKIT_WEB_URL: 'http://127.0.0.1:1',
      BRASKIT_REVIEW_MODEL: 'explicit review model',
    }),
  ).toEqual({
    SystemRoot: 'windows',
    USERPROFILE: 'user',
    BRASKIT_REVIEW_MODEL: 'explicit review model',
  })
})
