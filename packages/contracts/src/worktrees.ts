import { z } from 'zod'
import { defineCollectionTopic } from './collections.ts'
import { defineDomainCommand } from './commands.ts'
import { ProjectId } from './projects.ts'
import { defineMethod } from './rpc.ts'

const path = z.string().min(1).max(4096)
const ref = z.object({ worktreeId: z.uuid() })
export const WORKTREES_COLLECTION = 'worktrees'
export const STAGED_DIFF_MAX_BYTES = 128 * 1024
export const Worktree = z.object({
  id: ref.shape.worktreeId,
  projectId: ProjectId,
  path,
  gitDir: path,
})
export type Worktree = z.infer<typeof Worktree>
export const worktreesTopic = defineCollectionTopic({
  name: 'worktrees',
  scope: 'read',
  collection: WORKTREES_COLLECTION,
  entity: Worktree,
})
export const worktreeSupport = defineMethod({
  name: 'worktree.support',
  scope: 'read',
  params: z.strictObject({}),
  result: z.object({ available: z.boolean() }),
})
export const attachWorktree = defineDomainCommand({
  name: 'worktree.attach',
  scope: 'write',
  input: z.strictObject({ projectId: ProjectId, path }),
  result: ref,
})
export const readStagedWorktreeDiff = defineMethod({
  name: 'worktree.staged_diff',
  scope: 'write',
  replay: false,
  params: ref.strict(),
  result: z.object({ text: z.string().max(STAGED_DIFF_MAX_BYTES) }),
})
