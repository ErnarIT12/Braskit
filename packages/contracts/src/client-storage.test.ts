import { expect, test } from 'vitest'
import { ClientStorageKey } from './client-storage.ts'
test.each(['layout.main', 'settings'])('accepts key %s', (key) =>
  expect(ClientStorageKey.parse(key)).toBe(key),
)
test.each(['Layout', 'a:b', '../x', 'a'.repeat(65)])('rejects key %s', (key) =>
  expect(ClientStorageKey.safeParse(key).success).toBe(false),
)
