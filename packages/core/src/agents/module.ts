import { AgentEvents } from '@braskit/contracts'
import type { DomainModule } from '../types.ts'
import { projectAgentEvent } from './project.ts'
import { queueCommands } from './queue.ts'
import { sessionCommands } from './sessions.ts'

export const agentsModule: DomainModule = {
  name: 'agents',
  events: AgentEvents,
  commands: { ...sessionCommands, ...queueCommands },
  project: projectAgentEvent,
}
