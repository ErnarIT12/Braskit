import { expect, test } from 'vitest'
import { parseManifest } from './workspace.ts'
const path = 'packages/sample/package.json'
test('parses a manifest with a byte order mark', () =>
  expect(parseManifest(path, '\uFEFF{"name":"@braskit/sample"}')).toEqual({
    name: '@braskit/sample',
    dir: 'packages/sample',
    dependencies: [],
    hasNodeTypes: false,
  }))
test('names the manifest with invalid JSON', () =>
  expect(() => parseManifest(path, '{')).toThrow(
    /^Invalid JSON in packages\/sample\/package\.json: .+/,
  ))
test('requires a package name', () =>
  expect(() => parseManifest(path, '{}')).toThrow('Invalid workspace manifest: ' + path))
test('rejects dependencies that are not an object', () =>
  expect(() => parseManifest(path, '{"name":"a","dependencies":[]}')).toThrow(
    'Invalid dependencies in ' + path,
  ))
