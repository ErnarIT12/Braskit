import {
  PROJECTS_COLLECTION,
  WORKTREES_COLLECTION,
  Project,
  Worktree,
  attachWorktree,
  readStagedWorktreeDiff,
  worktreeSupport,
  worktreesTopic,
} from '@braskit/contracts'
import {
  ATTACH_WORKTREE,
  type CommandOutcome,
  type CoreStorage,
  type EventCore,
} from '@braskit/core'
import { RpcFailure, collectionTopic, method } from '@braskit/rpc'
import { WorktreeError, stagedDiff, trustedGit, verifyLinkedWorktree } from './git.ts'

const reject = (reason: string) => new RpcFailure('rejected', reason, { reason })

function attached(outcome: CommandOutcome) {
  if (outcome.status === 'rejected') throw reject(outcome.code)
  return { position: outcome.position, ...(outcome.result as { worktreeId: string }) }
}

export function worktreeMethods(core: EventCore, storage: CoreStorage) {
  let busy = false
  async function read<T>(operation: () => Promise<T>) {
    if (busy) throw reject('worktree_busy')
    busy = true
    try {
      return await operation()
    } catch (error) {
      if (error instanceof WorktreeError) throw reject(error.reason)
      throw error
    } finally {
      busy = false
    }
  }
  function project(projectId: string) {
    const row = Project.safeParse(storage.get(PROJECTS_COLLECTION, projectId))
    if (!row.success || row.data.inspection.status !== 'ok' || !row.data.inspection.isGitRepo)
      throw reject('project_not_found')
    return row.data
  }

  return [
    method(worktreeSupport, async () => ({ available: await trustedGit() })),
    method(attachWorktree, ({ commandId, input }, { session }) => {
      const previous = core.findOutcome(commandId, ATTACH_WORKTREE)
      if (previous) return attached(previous)
      return read(async () => {
        const parent = project(input.projectId)
        const child = await verifyLinkedWorktree(parent.path, input.path)
        if (project(input.projectId).path !== parent.path) throw reject('project_not_found')
        return attached(
          core.execute({
            id: commandId,
            type: ATTACH_WORKTREE,
            payload: { projectId: input.projectId, ...child },
            actor: { kind: 'user', id: session.id },
          }),
        )
      })
    }),
    method(readStagedWorktreeDiff, ({ worktreeId }) =>
      read(async () => {
        const row = Worktree.safeParse(storage.get(WORKTREES_COLLECTION, worktreeId))
        if (!row.success) throw reject('invalid_worktree')
        const parent = project(row.data.projectId)
        const child = await verifyLinkedWorktree(parent.path, row.data.path)
        if (
          child.gitDir !== row.data.gitDir ||
          child.path !== row.data.path ||
          project(parent.id).path !== parent.path
        )
          throw reject('invalid_worktree')
        const text = await stagedDiff(child)
        if (project(parent.id).path !== parent.path) throw reject('project_not_found')
        return { text }
      }),
    ),
  ]
}

export function worktreeTopics(storage: CoreStorage) {
  return [
    collectionTopic(worktreesTopic, {
      list: () => storage.list(WORKTREES_COLLECTION).map((row) => Worktree.parse(row)),
    }),
  ]
}
