import { PROJECTS_COLLECTION, WORKTREES_COLLECTION, Worktree } from '@braskit/contracts'
import { command, type DomainModule } from './types.ts'

export const ATTACH_WORKTREE = 'worktree.attach'
const attached = Worktree.strict()

// The server supplies canonical metadata only after verifying the explicit attachment.
export const worktreesModule: DomainModule = {
  name: 'worktrees',
  events: { 'worktree.attached': { version: 1, data: attached } },
  commands: {
    [ATTACH_WORKTREE]: command(attached.omit({ id: true }), (input, { read, newId }) => {
      if (!read.get(PROJECTS_COLLECTION, input.projectId))
        return { kind: 'reject', code: 'project_not_found', message: 'Project not found' }
      if (
        read.listWhere(WORKTREES_COLLECTION, { projectId: input.projectId, path: input.path })
          .length
      )
        return { kind: 'reject', code: 'already_attached', message: 'Worktree is already attached' }
      const id = newId()
      return {
        kind: 'accept',
        events: [{ type: 'worktree.attached', stream: 'worktree:' + id, data: { ...input, id } }],
        result: { worktreeId: id },
      }
    }),
  },
  project(row) {
    if (row.type !== 'worktree.attached') return []
    return [{ op: 'upsert', collection: WORKTREES_COLLECTION, entity: attached.parse(row.data) }]
  },
}
