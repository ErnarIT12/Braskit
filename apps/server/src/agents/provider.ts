import type { Capabilities, ProviderId } from '@braskit/contracts'

export type AgentTurn = {
  sessionId: string
  messageId: string
  turnId: string
  cwd: string
  text: string
  signal: AbortSignal
  onTextDelta?: (text: string) => void
}

// Trusted host injection only. Neither executable paths nor permissions come from RPC.
// This first bridge runs independent, read-only turns; it does not resume a provider thread.
export type AgentProvider = {
  readonly id: ProviderId
  run(input: AgentTurn): Promise<string>
}

export const readOnlyCapabilities: Capabilities = {
  transcript: 'structured',
  resume: false,
  fork: false,
  rollback: false,
  steer: null,
  interrupt: false,
  approvals: false,
  questions: false,
  planMode: false,
  images: false,
  subagents: false,
  usage: null,
  rateLimitSignals: false,
  modelSwitch: false,
  effortSwitch: false,
  permissionModes: [{ id: 'read-only', risk: 'supervised' }],
}
