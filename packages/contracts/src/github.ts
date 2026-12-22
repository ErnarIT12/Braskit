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

export type GitHubBridge = {
  readPage(request: GitHubReadRequest): Promise<GitHubReadResult>
  cancel(requestId: string): Promise<void>
  clear(): Promise<void>
}
