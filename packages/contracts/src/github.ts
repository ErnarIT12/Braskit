/** Only the public repository viewer in the desktop bridge uses this contract. */
export type GitHubList = 'issues' | 'pulls'
export type GitHubFilter = 'open' | 'closed' | 'all'
export type GitHubPage = 1 | 2 | 3
export type GitHubLanguage = 'en' | 'ru'

export type GitHubReadRequest = {
  requestId: string
  repository: string
  list: GitHubList
  filter: GitHubFilter
  page: GitHubPage
  language: GitHubLanguage
}

export type GitHubItem = {
  number: number
  title: string
  state: 'open' | 'closed'
  checksAvailable?: true
}

export type GitHubReadError =
  | 'invalid'
  | 'notPublic'
  | 'rateLimited'
  | 'network'
  | 'unavailable'
  | 'busy'
  | 'budget'
  | 'notApproved'
  | 'needsMain'

export type GitHubReadResult =
  | { kind: 'ready'; items: GitHubItem[]; hasNext: boolean; capped: boolean }
  | { kind: GitHubReadError }

export type GitHubChecksRequest = { requestId: string; pageRequestId: string; pullNumber: number }
export type GitHubCheckStatus =
  | 'queued'
  | 'in_progress'
  | 'completed'
  | 'waiting'
  | 'requested'
  | 'pending'
export type GitHubCheckConclusion =
  | 'success'
  | 'failure'
  | 'neutral'
  | 'cancelled'
  | 'skipped'
  | 'timed_out'
  | 'action_required'
  | 'stale'
  | 'startup_failure'
export type GitHubCheckRun = {
  id: number
  name: string
  status: GitHubCheckStatus
  conclusion: GitHubCheckConclusion | null
}
export type GitHubChecksResult =
  | { kind: 'ready'; headSha: string; items: GitHubCheckRun[]; total: number; capped: boolean }
  | { kind: GitHubReadError | 'staleHead' | 'unverifiedPage' }

export type GitHubBridge = {
  readPage(request: GitHubReadRequest): Promise<GitHubReadResult>
  readChecks?(request: GitHubChecksRequest): Promise<GitHubChecksResult>
  cancel(requestId: string): Promise<void>
  clear(): Promise<void>
}
