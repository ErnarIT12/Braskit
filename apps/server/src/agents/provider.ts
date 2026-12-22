import type { Capabilities, ProviderId } from '@braskit/contracts'
import type { ReviewTokenReport } from './review-token-report.ts'

export type AgentTurn = {
  sessionId: string
  messageId: string
  turnId: string
  cwd: string
  text: string
  signal: AbortSignal
  onTextDelta?: (text: string) => void
  // Trusted in-process observer of a valid Review response, not a settled turn or a bill.
  onReviewTokenReport?: (report: ReviewTokenReport) => void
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
