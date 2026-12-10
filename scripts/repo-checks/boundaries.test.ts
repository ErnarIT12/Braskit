import { expect, test } from 'vitest'
import { checkBoundaries, RULES } from './boundaries.ts'
import { loadWorkspacePackages, type WorkspacePackage } from './workspace.ts'
import { resolve } from 'node:path'
function pkg(name: string, dependencies: string[] = [], hasNodeTypes = false): WorkspacePackage {
  return { name, dir: 'packages/sample', dependencies, hasNodeTypes }
}
const contracts = '@braskit/contracts',
  server = '@braskit/server'
test('allows downward dependencies', () =>
  expect(checkBoundaries([pkg(server, [contracts]), pkg(contracts)], RULES)).toEqual([]))
test('reports upward dependencies once', () =>
  expect(checkBoundaries([pkg(contracts, [server]), pkg(server)], RULES)).toEqual([
    {
      file: 'packages/sample/package.json',
      check: 'boundaries',
      message: '@braskit/contracts (layer 0) must not depend on @braskit/server (layer 4)',
    },
  ]))
test('rejects peers', () =>
  expect(checkBoundaries([pkg('@braskit/web', [server])], RULES)).toHaveLength(1))
test('requires registration', () =>
  expect(checkBoundaries([pkg('unknown')], RULES)[0]?.message).toBe(
    'unknown is not registered in boundary rules',
  ))
test.each([
  contracts,
  '@braskit/i18n',
  '@braskit/rpc',
  '@braskit/core',
  '@braskit/client-core',
  '@braskit/provider-core',
  '@braskit/provider-replay',
])('keeps %s free of node types', (name) => {
  expect(checkBoundaries([pkg(name, [], true)], RULES).map((v) => v.message)).toEqual([
    name + ' is pure and must not depend on @types/node',
  ])
})
test('allows node types in ui', () =>
  expect(checkBoundaries([pkg('@braskit/ui', [], true)], RULES)).toEqual([]))
test('allows node types in the Claude adapter', () =>
  expect(checkBoundaries([pkg('@braskit/provider-claude', [], true)], RULES)).toEqual([]))
test('isolates tooling', () =>
  expect(checkBoundaries([pkg('@braskit/e2e', [server])], RULES)[0]?.message).toBe(
    '@braskit/e2e is a tooling package and must not depend on @braskit/server',
  ))
test('accepts workspace manifests', () =>
  expect(
    checkBoundaries(loadWorkspacePackages(resolve(import.meta.dirname, '../..')), RULES),
  ).toEqual([]))
const rules = { layers: { '@braskit/low': 0, '@braskit/high': 1 }, pure: ['@braskit/high'] }
test('keeps pure packages away from impure lower layers', () =>
  expect(
    checkBoundaries([pkg('@braskit/high', ['@braskit/low'])], rules).map((v) => v.message),
  ).toEqual(['@braskit/high is pure and must not depend on @braskit/low']))
test('requires dependencies to be registered', () =>
  expect(
    checkBoundaries([pkg('@braskit/high', ['@braskit/ghost'])], rules).map((v) => v.message),
  ).toEqual(['@braskit/ghost is not registered in boundary rules']))
test.each([
  ['client-core', 'core', 2, 2],
  ['rpc', 'ui', 1, 2],
] as const)('rejects dependencies from %s to %s', (source, target, a, b) => {
  expect(
    checkBoundaries([pkg('@braskit/' + source, ['@braskit/' + target])], RULES)[0]?.message,
  ).toBe(`@braskit/${source} (layer ${a}) must not depend on @braskit/${target} (layer ${b})`)
})
test('allows workbench dependencies on ui and i18n', () =>
  expect(
    checkBoundaries([pkg('@braskit/workbench', ['@braskit/ui', '@braskit/i18n'])], RULES),
  ).toEqual([]))
test.each(['@braskit/provider-replay', '@braskit/provider-claude'])(
  'allows %s to depend on provider-core',
  (name) => {
    expect(
      checkBoundaries(
        [pkg(name, ['@braskit/provider-core']), pkg('@braskit/provider-core', [contracts])],
        RULES,
      ),
    ).toEqual([])
  },
)
test('keeps the core below the providers', () =>
  expect(
    checkBoundaries([pkg('@braskit/core', ['@braskit/provider-core'])], RULES)[0]?.message,
  ).toBe('@braskit/core (layer 2) must not depend on @braskit/provider-core (layer 2)'))
