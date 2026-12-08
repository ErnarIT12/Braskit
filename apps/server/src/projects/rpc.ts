import {
  PROJECTS_COLLECTION,
  addProject,
  projectsTopic,
  refreshProject,
  removeProject,
  renameProject,
  type DomainCommandDef,
  type Project,
  type SessionInfo,
} from '@braskit/contracts'
import {
  PROJECT_COMMANDS,
  type CommandOutcome,
  type CoreStorage,
  type EventCore,
} from '@braskit/core'
import {
  RpcFailure,
  collectionTopic,
  method,
  type MethodHandler,
  type TopicHandler,
} from '@braskit/rpc'
import { resolveProjectPath } from './paths.ts'

const actor = (session: SessionInfo) => ({ kind: 'user' as const, id: session.id })
const reject = (reason: string, message: string) => new RpcFailure('rejected', message, { reason })

function accepted(outcome: CommandOutcome) {
  if (outcome.status === 'rejected') throw reject(outcome.code, outcome.message)
  return outcome
}

// The result of project.add comes from its receipt; method() checks it against the schema.
function added(outcome: CommandOutcome) {
  const { position, result } = accepted(outcome)
  return { position, ...(result as { projectId: string }) }
}

export function projectMethods(core: EventCore): MethodHandler[] {
  // A command whose input is the payload of the core command.
  function forward<I>(def: DomainCommandDef<I, unknown>, type: string): MethodHandler {
    return method(def, ({ commandId, input }, { session }) => {
      const command = { id: commandId, type, payload: input, actor: actor(session) }
      return { position: accepted(core.execute(command)).position }
    })
  }
  return [
    method(addProject, async ({ commandId, input }, { session }) => {
      const type = PROJECT_COMMANDS.add
      // A repeated command gets its first outcome, even if the folder has changed since.
      const previous = core.findOutcome(commandId, type)
      if (previous) return added(previous)
      const folder = await resolveProjectPath(input.path)
      if (!folder.ok) {
        // Another attempt with this id may have finished while this one read the disk.
        const finished = core.findOutcome(commandId, type)
        if (finished) return added(finished)
        throw reject(folder.code, folder.message)
      }
      const { path, pathKey, name } = folder
      const payload = { path, pathKey, name: input.name ?? name }
      return added(core.execute({ id: commandId, type, payload, actor: actor(session) }))
    }),
    forward(renameProject, PROJECT_COMMANDS.rename),
    forward(removeProject, PROJECT_COMMANDS.remove),
    forward(refreshProject, PROJECT_COMMANDS.refresh),
  ]
}

export function projectTopics(storage: CoreStorage): TopicHandler[] {
  return [
    collectionTopic(projectsTopic, {
      // The topic checks every row against the project schema before sending it.
      list: () => storage.list(PROJECTS_COLLECTION) as Project[],
    }),
  ]
}
