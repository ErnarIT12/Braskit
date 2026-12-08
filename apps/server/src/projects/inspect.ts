import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { ProjectEvents } from '@braskit/contracts'
import {
  PROJECT_COMMANDS,
  type CompleteInspectionPayload,
  type EffectCommand,
  type EffectHandler,
} from '@braskit/core'

// The outbox stores the payload as JSON, so it is checked like any other input.
const Payload = ProjectEvents['project.added'].data.pick({ projectId: true, path: true })

function complete(payload: CompleteInspectionPayload): EffectCommand {
  return { type: PROJECT_COMMANDS.completeInspection, payload }
}

async function inspect(path: string): Promise<Omit<CompleteInspectionPayload, 'projectId'>> {
  try {
    if (!(await stat(path)).isDirectory()) return { status: 'not_directory', isGitRepo: false }
  } catch (error) {
    const code =
      error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'unknown error'
    if (code === 'ENOENT') return { status: 'missing', isGitRepo: false }
    return { status: 'error', isGitRepo: false, message: `Could not read the folder (${code})` }
  }
  // A directory in a repository, a file in a linked worktree or a submodule.
  const isGitRepo = await stat(join(path, '.git')).then(
    () => true,
    () => false,
  )
  return { status: 'ok', isGitRepo }
}

function unfinished(payload: unknown, message: string): EffectCommand[] {
  const parsed = Payload.safeParse(payload)
  if (!parsed.success) return []
  const { projectId } = parsed.data
  return [complete({ projectId, status: 'error', isGitRepo: false, message })]
}

export const inspectProjectHandler: EffectHandler = {
  async run(payload) {
    const { projectId, path } = Payload.parse(payload)
    return [complete({ projectId, ...(await inspect(path)) })]
  },
  onFailed: (payload) => unfinished(payload, 'Inspection failed'),
  onAbandoned: (payload) => unfinished(payload, 'Inspection was interrupted'),
}
