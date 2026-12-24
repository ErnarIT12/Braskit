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
      ws_no_buffer_util: '0',
      WS_NO_UTF_8_VALIDATE: '0',
    }),
  ).toEqual({
    SystemRoot: 'windows',
    USERPROFILE: 'user',
    BRASKIT_REVIEW_MODEL: 'explicit review model',
    WS_NO_BUFFER_UTIL: '1',
    WS_NO_UTF_8_VALIDATE: '1',
  })
})

test('Draft Coding configuration is separate and only forwarded with explicit opt-in', () => {
  const config = {
    BRASKIT_DRAFT_CODING_ENABLE: '0',
    BRASKIT_DRAFT_CODING_API_KEY: 'test-value',
    BRASKIT_DRAFT_CODING_MODEL: 'test-model',
    OPENAI_API_KEY: 'ambient',
  }
  expect(packagedServerEnv(config)).toEqual({ WS_NO_BUFFER_UTIL: '1', WS_NO_UTF_8_VALIDATE: '1' })
  expect(packagedServerEnv({ ...config, BRASKIT_DRAFT_CODING_ENABLE: '1' })).toEqual({
    BRASKIT_DRAFT_CODING_ENABLE: '1',
    BRASKIT_DRAFT_CODING_API_KEY: 'test-value',
    BRASKIT_DRAFT_CODING_MODEL: 'test-model',
    WS_NO_BUFFER_UTIL: '1',
    WS_NO_UTF_8_VALIDATE: '1',
  })
})

test('parallel coding requires a second explicit opt-in and remains separate from ambient keys', () => {
  const env = {
    BRASKIT_DRAFT_CODING_PARALLEL_ENABLE: '1',
    BRASKIT_DRAFT_CODING_ENABLE: '0',
    OPENAI_API_KEY: 'ambient',
  }
  expect(packagedServerEnv(env)).not.toHaveProperty('BRASKIT_DRAFT_CODING_PARALLEL_ENABLE')
  expect(packagedServerEnv({ ...env, BRASKIT_DRAFT_CODING_ENABLE: '1' })).toHaveProperty(
    'BRASKIT_DRAFT_CODING_PARALLEL_ENABLE',
    '1',
  )
  expect(
    packagedServerEnv({
      ...env,
      BRASKIT_DRAFT_CODING_ENABLE: '1',
      BRASKIT_DRAFT_CODING_PARALLEL_ENABLE: '0',
    }),
  ).not.toHaveProperty('BRASKIT_DRAFT_CODING_PARALLEL_ENABLE')
})

test('cross-project pairs require all three explicit flags and forward only the canonical flag', () => {
  const keys = [
    'BRASKIT_DRAFT_CODING_ENABLE',
    'BRASKIT_DRAFT_CODING_PARALLEL_ENABLE',
    'BRASKIT_DRAFT_CODING_CROSS_PROJECT_ENABLE',
  ]
  for (let mask = 0; mask < 8; mask++) {
    const env = Object.fromEntries(keys.map((key, i) => [key, mask & (1 << i) ? '1' : '0']))
    const result = packagedServerEnv({
      ...env,
      braskit_draft_coding_cross_project_enable: '1',
      OPENAI_API_KEY: 'ambient',
    })
    if (mask === 7) expect(result).toHaveProperty(keys[2]!, '1')
    else expect(result).not.toHaveProperty(keys[2]!)
    expect(result).not.toHaveProperty('braskit_draft_coding_cross_project_enable')
    expect(result).not.toHaveProperty('OPENAI_API_KEY')
  }
})
