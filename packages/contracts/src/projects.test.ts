import { expect, test } from 'vitest'
import { Project, ProjectName, ProjectEvents, addProject } from './projects.ts'
const projectId = '550e8400-e29b-41d4-a716-446655440000'
const timestamp = '2026-01-01T00:00:00Z'
const project = {
  id: projectId,
  name: 'Braskit',
  path: '/projects/app',
  pathKey: '/projects/app',
  addedAt: timestamp,
  updatedAt: timestamp,
  inspection: { status: 'pending', isGitRepo: false, inspectedAt: null },
}
test('validates project inspection status', () => {
  expect(Project.parse(project)).toEqual(project)
  expect(
    Project.safeParse({ ...project, inspection: { ...project.inspection, status: 'other' } })
      .success,
  ).toBe(false)
})
test('trims and bounds project names', () => {
  expect(ProjectName.parse('  Braskit  ')).toBe('Braskit')
  for (const name of ['', '   ', 'a'.repeat(121)])
    expect(ProjectName.safeParse(name).success).toBe(false)
})
test('bounds paths for new projects', () =>
  expect(
    addProject.params.safeParse({ commandId: projectId, input: { path: 'x'.repeat(4097) } })
      .success,
  ).toBe(false))
test.each([
  [
    'project.added',
    { projectId, name: project.name, path: project.path, pathKey: project.pathKey },
  ],
  ['project.renamed', { projectId, name: 'Renamed' }],
  ['project.removed', { projectId }],
  ['project.inspection_requested', { projectId }],
  ['project.inspected', { projectId, status: 'ok', isGitRepo: true }],
] as const)('validates versioned %s data', (name, data) => {
  expect(ProjectEvents[name].version).toBe(1)
  expect(ProjectEvents[name].data.parse(data)).toEqual(data)
})
test('requires a completed inspection for inspected events', () =>
  expect(
    ProjectEvents['project.inspected'].data.safeParse({
      projectId,
      status: 'pending',
      isGitRepo: false,
    }).success,
  ).toBe(false))
