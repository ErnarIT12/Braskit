import type {
  AppliedConfig,
  Capabilities,
  EffortLevel,
  ModelInfo,
  PermissionModeId,
  ProviderId,
  ProviderStatus,
  RequestResponse,
} from '@braskit/contracts'
import type { ProviderErrorCode, ProviderEvent } from './events.ts'

// The part of an AbortSignal this package relies on. It has neither the DOM nor the Node.js
// types, and the real signal of both fits this shape.
//
// The members here and the calls of an adapter that take a signal are function properties:
// TypeScript lets a method ask for a richer parameter than its interface gives, so an adapter
// could use a part of a real signal that its caller never passed.
export type AbortSignalLike = {
  readonly aborted: boolean
  readonly addEventListener: (
    type: 'abort',
    listener: () => void,
    options?: { once?: boolean },
  ) => void
  readonly removeEventListener: (type: 'abort', listener: () => void) => void
}

export type SessionOptions = {
  // The id of the session in the application.
  sessionId: string
  // The directory the agent works in. The adapter normalizes it.
  cwd: string
  // The root of the project: the main repository when `cwd` is a worktree of it.
  projectRoot: string
  resume: { providerSessionId: string } | null
  model: string | null
  effort: EffortLevel | null
  permissionMode: PermissionModeId
  mcpServers: Readonly<
    Record<string, { type: 'http'; url: string; headers?: Readonly<Record<string, string>> }>
  >
  // What the application adds to the environment of the agent. It cannot replace the
  // variables the adapter forbids.
  env: Readonly<Record<string, string>>
}

export type OutgoingMessage = { messageId: string; text: string; delivery: 'turn' | 'steer' }
// The ids of the messages the provider still holds and of those it dropped.
export type InterruptReceipt = { stillQueued: readonly string[]; cancelled: readonly string[] }
export type SessionConfig = {
  model?: string | null
  effort?: EffortLevel | null
  permissionMode?: PermissionModeId
}
export type CloseReason = 'user' | 'shutdown' | 'idle' | 'replaced'

export interface ProviderAdapter {
  readonly id: ProviderId
  readonly capabilities: Capabilities
  readonly probe: (signal: AbortSignalLike) => Promise<ProviderStatus>
  readonly listModels: (signal: AbortSignalLike) => Promise<readonly ModelInfo[]>
  // Rejects with a ProviderError when the session cannot be opened.
  openSession(options: SessionOptions): Promise<ProviderSession>
}

export interface ProviderSession {
  // Has one consumer and ends after `session_closed`.
  readonly events: AsyncIterable<ProviderEvent>
  // Resolves when the message is written to the provider. That the provider took it is
  // reported by `message_accepted`.
  send(message: OutgoingMessage): Promise<void>
  // The turn ends with `turn_completed` and the outcome `interrupted`.
  interrupt(): Promise<InterruptReceipt>
  respond(requestKey: string, response: RequestResponse): Promise<void>
  // Only between turns, otherwise it rejects with `session_busy`. Resolves to what this call
  // applied, which can differ from what was asked.
  configure(
    config: SessionConfig,
  ): Promise<Partial<Pick<AppliedConfig, 'model' | 'effort' | 'permissionMode'>>>
  // Ends the process tree. Calling it again does nothing.
  close(reason: CloseReason): Promise<void>
  // Kills the process tree at once: no promises, no events, safe to call again. For a second
  // shutdown signal; a provider without processes does not have it.
  killNow?(): void
}

export class ProviderError extends Error {
  override readonly name = 'ProviderError'
  readonly code: ProviderErrorCode
  readonly retryable: boolean

  constructor(code: ProviderErrorCode, message: string, retryable: boolean) {
    super(message)
    this.code = code
    this.retryable = retryable
  }
}
