import {
  AGENT_SESSIONS_COLLECTION,
  AgentSession,
  renameReviewSession,
  type Scope,
} from '@braskit/contracts'
import {
  AGENT_COMMANDS,
  agentsModule,
  createEventCore,
  createMemoryStorage,
  projectsModule,
  readOnlyReviewCapabilities,
} from '@braskit/core'
import { expect, test } from 'vitest'
import { reviewSessionRenameMethod } from './review-session-rename.ts'

const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
function fixture() {
  let next = 0,
    command = 100,
    open = true,
    committed = true
  const storage = createMemoryStorage()
  const core = createEventCore({
    storage,
    modules: [projectsModule, agentsModule],
    clock: { now: () => 1000 },
    newId: () => uuid(++next),
  })
  const run = (type: string, payload: unknown) =>
    core.execute({ id: uuid(++command), type, payload, actor: { kind: 'user', id: uuid(900) } })
  run('project.add', {
    path: '/review-rename-fixture',
    pathKey: '/review-rename-fixture',
    name: 'Fixture',
  })
  const projectId = storage.list('projects')[0]!.id
  run('project.inspection.complete', { projectId, status: 'ok', isGitRepo: false })
  const created = run(AGENT_COMMANDS.create, {
    projectId,
    provider: 'openai-review',
    capabilities: readOnlyReviewCapabilities,
    title: null,
    model: null,
    effort: null,
    permissionMode: 'read-only',
  })
  if (created.status !== 'accepted') throw Error('Fixture session rejected')
  const sessionId = (created.result as { sessionId: string }).sessionId
  const read = () => AgentSession.parse(storage.get(AGENT_SESSIONS_COLLECTION, sessionId))
  const method = reviewSessionRenameMethod(core, () => committed)
  const input = {
    projectId,
    sessionId,
    expectedTitle: null,
    expectedTitleRevision: 0,
    title: 'Named review',
  }
  const context = (scopes: readonly Scope[] = ['read', 'write']) => ({
    session: { id: uuid(901), scopes },
    connection: { isOpen: () => open, onClose: () => () => {} },
  })
  return {
    core,
    method,
    input,
    read,
    context,
    setOpen(value: boolean) {
      open = value
    },
    setCommitted(value: boolean) {
      committed = value
    },
  }
}
test('dedicated non-replaying local method persists one exact title and returns its event position', async () => {
  const h = fixture()
  expect(h.method.name).toBe(renameReviewSession.name)
  expect(renameReviewSession.replay).toBe(false)
  const before = h.core.position()
  const response = await h.method.invoke(h.input, h.context())
  expect(response).toEqual({
    projectId: h.input.projectId,
    sessionId: h.input.sessionId,
    title: h.input.title,
    position: before + 1,
  })
  expect(h.read()).toMatchObject({ title: h.input.title, titleRevision: before + 1 })
  await expect(h.method.invoke(h.input, h.context())).rejects.toMatchObject({
    code: 'rejected',
    data: { reason: 'title_conflict' },
  })
  expect(h.core.position()).toBe(before + 1)
})
test.each(['readOnly', 'writeOnly', 'closed', 'transaction', 'extra'] as const)(
  'refuses unauthorized or invalid rename: %s',
  async (mode) => {
    const h = fixture(),
      before = h.core.position()
    if (mode === 'closed') h.setOpen(false)
    if (mode === 'transaction') h.setCommitted(false)
    const input = mode === 'extra' ? { ...h.input, commandId: uuid(1) } : h.input
    const scopes: readonly Scope[] =
      mode === 'readOnly' ? ['read'] : mode === 'writeOnly' ? ['write'] : ['read', 'write']
    await expect(h.method.invoke(input, h.context(scopes))).rejects.toMatchObject({
      code: mode === 'extra' ? 'bad_request' : 'forbidden',
    })
    expect(h.read().title).toBeNull()
    expect(h.core.position()).toBe(before)
  },
)
