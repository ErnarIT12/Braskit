import { test, expect } from 'vitest'
import type { CollectionState, ConnectionState } from '@braskit/client-core'
import type { Worktree } from '@braskit/contracts'
import { NOW, project } from './projects/fake-session.ts'
import { createStagedAuthority, stagedWorktree, stagedProject } from './staged-snapshot.ts'

const p = project('p', 'Project', {
  inspection: { status: 'ok', isGitRepo: true, inspectedAt: NOW },
})
const w: Worktree = { id: 'w', projectId: p.id, path: '/fixture/w', gitDir: '/fixture/git' }
test('exact ready registration is required for both rows', () => {
  const projects = {
    status: 'ready',
    seq: 1,
    ids: [p.id],
    byId: { [p.id]: p },
  } satisfies CollectionState<typeof p>
  const trees = {
    status: 'ready',
    seq: 1,
    ids: [w.id],
    byId: { [w.id]: w },
  } satisfies CollectionState<Worktree>
  expect(stagedProject(projects, p.id)).toBe(p)
  expect(stagedWorktree(trees, w.id, p.id)).toBe(w)
  expect(stagedProject({ ...projects, ids: [] }, p.id)).toBeNull()
  expect(stagedProject({ ...projects, status: 'stale' }, p.id)).toBeNull()
  expect(stagedWorktree({ ...trees, ids: [] }, w.id, p.id)).toBeNull()
  expect(stagedWorktree({ ...trees, status: 'loading' }, w.id, p.id)).toBeNull()
  expect(stagedWorktree(trees, w.id, 'other')).toBeNull()
  expect(
    stagedWorktree({ ...trees, byId: { [w.id]: { ...w, id: 'other' } } }, w.id, p.id),
  ).toBeNull()
})

test('a refresh lease requires current exact owners and cannot revive after explicit invalidation', () => {
  const root = document.createElement('section')
  const connection = { status: 'connecting', attempt: 1 } satisfies ConnectionState
  const saved = { root, document, connection, project: p, worktree: w, outside: false }
  let owner: typeof saved | null = saved
  const authority = createStagedAuthority(() => owner)
  const revision = authority.start()
  const ticket = authority.capture(revision)!
  expect(authority.permits(ticket)).toBe(true)
  owner = { ...saved, worktree: { ...w } }
  expect(authority.permits(ticket)).toBe(false)
  owner = { ...saved, project: { ...p } }
  expect(authority.permits(ticket)).toBe(false)
  owner = { ...saved, outside: true }
  expect(authority.permits(ticket)).toBe(false)
  owner = null
  expect(authority.permits(ticket)).toBe(false)
  owner = saved
  const fresh = authority.invalidate()
  expect(authority.capture(revision)).toBeNull()
  expect(authority.permits(ticket)).toBe(false)
  const next = authority.capture(fresh)!
  expect(authority.permits(next)).toBe(true)
  authority.stop()
  expect(authority.capture(fresh)).toBeNull()
  expect(authority.permits(next)).toBe(false)
  const restarted = authority.start()
  expect(authority.permits(ticket)).toBe(false)
  expect(authority.capture(restarted)).not.toBeNull()
})
