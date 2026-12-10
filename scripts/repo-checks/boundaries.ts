import type { Violation, WorkspacePackage } from './workspace.ts'
export type BoundaryRules = { layers: Record<string, number>; pure: string[] }
export const RULES: BoundaryRules = {
  layers: {
    '@braskit/contracts': 0,
    '@braskit/i18n': 1,
    '@braskit/rpc': 1,
    '@braskit/core': 2,
    '@braskit/client-core': 2,
    '@braskit/provider-core': 2,
    '@braskit/ui': 2,
    '@braskit/workbench': 3,
    '@braskit/provider-replay': 3,
    '@braskit/provider-claude': 3,
    '@braskit/server': 4,
    '@braskit/web': 4,
    '@braskit/desktop': 5,
    '@braskit/repo-scripts': 9,
    '@braskit/e2e': 9,
  },
  pure: [
    '@braskit/contracts',
    '@braskit/i18n',
    '@braskit/rpc',
    '@braskit/core',
    '@braskit/client-core',
    '@braskit/provider-core',
    '@braskit/provider-replay',
  ],
}
export function checkBoundaries(pkgs: WorkspacePackage[], rules: BoundaryRules): Violation[] {
  const violations: Violation[] = []
  for (const { name, dir, dependencies, hasNodeTypes } of pkgs) {
    const report = (message: string) =>
      violations.push({ file: dir + '/package.json', check: 'boundaries', message })
    const layer = rules.layers[name],
      pure = rules.pure.includes(name)
    if (layer === undefined) {
      report(name + ' is not registered in boundary rules')
      continue
    }
    if (pure && hasNodeTypes) report(name + ' is pure and must not depend on @types/node')
    for (const dep of dependencies) {
      const target = rules.layers[dep]
      if (layer === 9) report(name + ' is a tooling package and must not depend on ' + dep)
      else if (target === undefined) report(dep + ' is not registered in boundary rules')
      else if (target >= layer)
        report(`${name} (layer ${layer}) must not depend on ${dep} (layer ${target})`)
      else if (pure && !rules.pure.includes(dep))
        report(name + ' is pure and must not depend on ' + dep)
    }
  }
  return violations
}
