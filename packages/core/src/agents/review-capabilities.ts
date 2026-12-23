import type { Capabilities } from '@braskit/contracts'

export const readOnlyReviewCapabilities: Capabilities = {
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
