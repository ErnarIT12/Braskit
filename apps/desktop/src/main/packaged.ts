import { join } from 'node:path'

export function packagedLayout(resources: string) {
  return {
    nodePath: join(resources, 'runtime', 'node.exe'),
    entry: join(resources, 'server', 'main.mjs'),
    web: join(resources, 'web'),
  }
}

// Keep system/profile settings and the already explicit provider opt-in. In particular, never
// pass through PATH, NODE_OPTIONS, NODE_PATH, or dev executable/renderer settings.
export function packagedServerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const allowed = new Set([
    'SYSTEMROOT',
    'WINDIR',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'BRASKIT_REVIEW_API_KEY',
    'BRASKIT_REVIEW_MODEL',
  ])
  if (env.BRASKIT_DRAFT_CODING_ENABLE === '1') {
    allowed.add('BRASKIT_DRAFT_CODING_ENABLE')
    allowed.add('BRASKIT_DRAFT_CODING_API_KEY')
    allowed.add('BRASKIT_DRAFT_CODING_MODEL')
    if (env.BRASKIT_DRAFT_CODING_PARALLEL_ENABLE === '1')
      allowed.add('BRASKIT_DRAFT_CODING_PARALLEL_ENABLE')
  }
  return {
    ...Object.fromEntries(Object.entries(env).filter(([key]) => allowed.has(key.toUpperCase()))),
    ...(env.BRASKIT_DRAFT_CODING_ENABLE === '1' &&
      env.BRASKIT_DRAFT_CODING_PARALLEL_ENABLE === '1' &&
      env.BRASKIT_DRAFT_CODING_CROSS_PROJECT_ENABLE === '1' && {
        BRASKIT_DRAFT_CODING_CROSS_PROJECT_ENABLE: '1',
      }),
    // Use ws's own implementations, not optional addons resolved from parent directories.
    WS_NO_BUFFER_UTIL: '1',
    WS_NO_UTF_8_VALIDATE: '1',
  }
}
