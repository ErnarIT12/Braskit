import { AgentEvents } from '@braskit/contracts'
import type { DomainModule } from '../types.ts'
import { observeCommands } from './observe.ts'
import { projectAgentEvent } from './project.ts'
import { queueCommands } from './queue.ts'
import { requestCommands } from './requests.ts'
import { reviewBatchCommands } from './review-batch.ts'
import { sessionCommands } from './sessions.ts'

export const agentsModule: DomainModule = {
  name: 'agents',
  events: AgentEvents,
  commands: {
    ...sessionCommands,
    ...queueCommands,
    ...observeCommands,
    ...requestCommands,
    ...reviewBatchCommands,
  },
  project: projectAgentEvent,
}
