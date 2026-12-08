import { test, expect, vi } from 'vitest'
import { Project } from '@braskit/contracts'
import { createEventCore, createMemoryStorage, projectsModule } from './index.ts'
const projectId = '550e8400-e29b-41d4-a716-446655440000'
function setup() {
  let id = 0
  const storage = createMemoryStorage()
  const core = createEventCore({
    storage,
    modules: [projectsModule],
    clock: { now: () => 1000 + id },
    newId: () => projectId,
  })
  const run = (type: string, payload: unknown) =>
    core.execute({
      id: String(++id),
      type: 'project.' + type,
      payload,
      actor: { kind: 'user', id: 'me' },
    })
  return {
    storage,
    core,
    run,
    add: () => run('add', { path: '/A', pathKey: '/a', name: 'Example' }),
  }
}
test('adds a project and reserves its path until removal', () => {
  const { storage, core, run, add } = setup()
  const listener = vi.fn()
  core.onCommit(listener)
  expect(add()).toMatchObject({ result: { projectId }, position: 2 })
  expect(listener.mock.calls[0]?.[0].ops).toHaveLength(2)
  expect(storage.get('projects', projectId)?.inspection).toMatchObject({ status: 'pending' })
  expect(storage.claimEffects({ now: 2000, limit: 1 })[0]).toMatchObject({
    type: 'project.inspect',
    lane: 'project:' + projectId,
    payload: { projectId, path: '/A' },
  })
  expect(add()).toMatchObject({ code: 'project_path_exists' })
  run('remove', { projectId })
  expect(storage.get('projects', projectId)).toBeNull()
  expect(
    run('inspection.complete', { projectId, status: 'missing', isGitRepo: false }),
  ).toMatchObject({ status: 'accepted', position: 3 })
  expect(add()).toMatchObject({ position: 5 })
})
test('renames, inspects and refreshes a project', () => {
  const { storage, add, run } = setup()
  add()
  expect(run('rename', { projectId, name: 'Example' })).toMatchObject({ position: 2 })
  run('rename', { projectId, name: 'New' })
  run('inspection.complete', { projectId, status: 'ok', isGitRepo: true })
  expect(storage.get('projects', projectId)).toMatchObject({
    name: 'New',
    inspection: { status: 'ok', isGitRepo: true, inspectedAt: new Date(1004).toISOString() },
  })
  run('refresh', { projectId })
  expect(storage.get('projects', projectId)?.inspection).toMatchObject({ status: 'pending' })
})
test('enqueues a new inspection on refresh', () => {
  const { storage, add, run } = setup()
  add()
  const [first] = storage.claimEffects({ now: 2000, limit: 1 })
  storage.completeEffect(first!.id)
  run('refresh', { projectId })
  expect(storage.claimEffects({ now: 2000, limit: 2 })).toEqual([
    expect.objectContaining({
      type: 'project.inspect',
      lane: 'project:' + projectId,
      payload: { projectId, path: '/A' },
    }),
  ])
})
test('updates only the modification time on rename', () => {
  const { storage, add, run } = setup()
  add()
  run('rename', { projectId, name: 'New' })
  expect(storage.get('projects', projectId)).toMatchObject({
    addedAt: new Date(1001).toISOString(),
    updatedAt: new Date(1002).toISOString(),
  })
})
test('sets and clears the inspection message', () => {
  const { storage, add, run } = setup()
  add()
  const message = () => Project.parse(storage.get('projects', projectId)).inspection.message
  run('inspection.complete', { projectId, status: 'error', isGitRepo: false, message: 'Denied' })
  expect(message()).toBe('Denied')
  run('inspection.complete', { projectId, status: 'ok', isGitRepo: false })
  expect(message()).toBeUndefined()
})
test.each(['remove', 'rename', 'refresh'])('rejects %s for an unknown project', (type) =>
  expect(setup().run(type, { projectId, name: 'X' })).toMatchObject({ code: 'project_not_found' }),
)
