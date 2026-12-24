import type {
  GitHubItem,
  GitHubChecksRequest,
  GitHubChecksResult,
  GitHubLanguage,
  GitHubReadRequest,
  GitHubReadResult,
} from '@braskit/contracts'
import {
  record,
  matchesAscii,
  positiveId,
  repoIdentity,
  sameRepoHead,
  projectCheckRuns,
} from './public-github-checks.ts'

const API = 'https://api.github.com'
const SIZE = 10
const LAST_PAGE = 3
const WINDOW_PAGES = 12
const WINDOW_PROMPTS = 3
const DEADLINE_MS = 10_000
const META_LIMIT = 128 * 1024
const PAGE_LIMIT = 1024 * 1024
const OWNER = /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i
const REPO = /^[a-z0-9_.-]{1,100}$/i
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

type Get = (url: string, options: RequestInit) => Promise<Response>
type Unavailable = { kind: 'notPublic' | 'rateLimited' | 'network' | 'unavailable' }
type JsonResult = { kind: 'json'; value: unknown } | Unavailable

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && REQUEST_ID.test(value)
}

function readRequest(value: unknown): GitHubReadRequest | null {
  if (
    !record(value) ||
    Object.keys(value).length !== 6 ||
    !['requestId', 'repository', 'list', 'filter', 'page', 'language'].every((key) =>
      Object.hasOwn(value, key),
    )
  )
    return null
  const { requestId, repository, list, filter, page, language } = value
  if (
    !validId(requestId) ||
    typeof repository !== 'string' ||
    repository.length > 140 ||
    /[^a-z0-9/_.-]/i.test(repository) ||
    (list !== 'issues' && list !== 'pulls') ||
    (filter !== 'open' && filter !== 'closed' && filter !== 'all') ||
    (page !== 1 && page !== 2 && page !== LAST_PAGE) ||
    (language !== 'en' && language !== 'ru')
  )
    return null
  const [owner, repo, extra] = repository.split('/')
  if (!owner || !repo || extra !== undefined || !OWNER.test(owner) || !REPO.test(repo)) return null
  if (repo === '.' || repo === '..') return null
  return { requestId, repository: repository.toLowerCase(), list, filter, page, language }
}

function discard(response: Response) {
  void response.body?.cancel().catch(() => {})
}

async function boundedJson(response: Response, limit: number, signal: AbortSignal) {
  const length = response.headers.get('content-length')
  const media = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (
    !response.body ||
    (length !== null && Number(length) > limit) ||
    (media !== 'application/json' && media !== 'application/vnd.github+json')
  ) {
    discard(response)
    throw new Error('Unexpected GitHub response')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let json = ''
  try {
    for (;;) {
      signal.throwIfAborted()
      const result = await reader.read()
      if (result.done) break
      bytes += result.value.byteLength
      if (bytes > limit) throw new Error('GitHub response too large')
      json += decoder.decode(result.value, { stream: true })
    }
    signal.throwIfAborted()
    return JSON.parse(json + decoder.decode()) as unknown
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

async function getJson(
  get: Get,
  url: string,
  limit: number,
  signal: AbortSignal,
): Promise<JsonResult> {
  let response: Response
  try {
    signal.throwIfAborted()
    response = await get(url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Braskit',
      },
    })
  } catch {
    return { kind: signal.aborted ? 'unavailable' : 'network' }
  }
  if (signal.aborted || response.redirected || (response.url && response.url !== url)) {
    discard(response)
    return { kind: 'unavailable' }
  }
  if (!response.ok) {
    discard(response)
    if (
      response.status === 429 ||
      (response.status === 403 &&
        (response.headers.get('x-ratelimit-remaining') === '0' ||
          response.headers.has('retry-after')))
    )
      return { kind: 'rateLimited' }
    if ([401, 403, 404, 451].includes(response.status)) return { kind: 'notPublic' }
    return { kind: 'unavailable' }
  }
  try {
    return { kind: 'json', value: await boundedJson(response, limit, signal) }
  } catch {
    return { kind: 'unavailable' }
  }
}

function publicRepo(value: unknown, repository: string): boolean {
  return (
    record(value) &&
    value.private === false &&
    value.visibility === 'public' &&
    typeof value.full_name === 'string' &&
    matchesAscii(value.full_name, repository)
  )
}

type PageGrant = {
  requestId: string
  repository: string
  repoId: number
  heads: ReadonlyMap<number, string>
}
type PageOutcome = { result: GitHubReadResult; grant: PageGrant | null }
function rows(
  value: unknown,
  request: GitHubReadRequest,
  repoId: number | null,
): { items: GitHubItem[]; heads: Map<number, string> } | null {
  if (!Array.isArray(value) || value.length > SIZE) return null
  const items: GitHubItem[] = []
  const heads = new Map<number, string>()
  const numbers = new Set<number>()
  const repo = API + '/repos/' + request.repository
  for (const row of value) {
    if (!record(row)) return null
    if (request.list === 'issues') {
      if (!matchesAscii(row.repository_url, repo)) return null
      if (Object.hasOwn(row, 'pull_request')) continue
    }
    if (
      typeof row.number !== 'number' ||
      !Number.isSafeInteger(row.number) ||
      row.number < 1 ||
      numbers.has(row.number) ||
      typeof row.title !== 'string' ||
      (row.state !== 'open' && row.state !== 'closed') ||
      (request.filter !== 'all' && request.filter !== row.state)
    )
      return null
    if (request.list === 'pulls' && !matchesAscii(row.url, repo + '/pulls/' + row.number))
      return null
    // GitHub's title is untrusted plain text and never becomes a link, HTML or Markdown.
    const title = row.title
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .trim()
      .slice(0, 240)
    if (!title) return null
    numbers.add(row.number)
    const sha = request.list === 'pulls' ? sameRepoHead(row, request.repository, repoId) : null
    if (sha) heads.set(row.number, sha)
    items.push({
      number: row.number,
      title,
      state: row.state,
      ...(sha ? { checksAvailable: true as const } : {}),
    })
  }
  return { items, heads }
}

async function load(
  get: Get,
  request: GitHubReadRequest,
  signal: AbortSignal,
): Promise<PageOutcome> {
  const repo = API + '/repos/' + request.repository
  const metadata = await getJson(get, repo, META_LIMIT, signal)
  if (metadata.kind !== 'json') return { result: metadata, grant: null }
  if (!publicRepo(metadata.value, request.repository))
    return { result: { kind: 'notPublic' }, grant: null }
  const repoId = repoIdentity(metadata.value)
  const query = new URLSearchParams({
    state: request.filter,
    per_page: String(SIZE),
    page: String(request.page),
  })
  const page = await getJson(get, repo + '/' + request.list + '?' + query, PAGE_LIMIT, signal)
  if (page.kind !== 'json') return { result: page, grant: null }
  const projected = rows(page.value, request, repoId)
  if (!projected) return { result: { kind: 'unavailable' }, grant: null }
  // GitHub's Issues page may contain only PRs. Pagination uses the raw row count.
  const fullPage = Array.isArray(page.value) && page.value.length === SIZE
  return {
    result: {
      kind: 'ready',
      items: projected.items,
      hasNext: fullPage && request.page < LAST_PAGE,
      capped: fullPage && request.page === LAST_PAGE,
    },
    grant:
      repoId !== null && projected.heads.size > 0
        ? {
            requestId: request.requestId,
            repository: request.repository,
            repoId,
            heads: projected.heads,
          }
        : null,
  }
}
function checkRequest(input: unknown): GitHubChecksRequest | null {
  if (
    !record(input) ||
    Object.keys(input).length !== 3 ||
    !['requestId', 'pageRequestId', 'pullNumber'].every((key) => Object.hasOwn(input, key))
  )
    return null
  const { requestId, pageRequestId, pullNumber } = input
  return validId(requestId) &&
    validId(pageRequestId) &&
    requestId !== pageRequestId &&
    positiveId(pullNumber)
    ? { requestId, pageRequestId, pullNumber }
    : null
}
async function loadChecks(
  get: Get,
  grant: PageGrant,
  pullNumber: number,
  sha: string,
  signal: AbortSignal,
): Promise<GitHubChecksResult> {
  const repo = API + '/repos/' + grant.repository
  const metadata = await getJson(get, repo, META_LIMIT, signal)
  if (metadata.kind !== 'json') return metadata
  if (!publicRepo(metadata.value, grant.repository)) return { kind: 'notPublic' }
  if (repoIdentity(metadata.value) !== grant.repoId) return { kind: 'staleHead' }
  const detail = await getJson(get, repo + '/pulls/' + pullNumber, PAGE_LIMIT, signal)
  if (detail.kind !== 'json') return detail
  if (
    !record(detail.value) ||
    detail.value.number !== pullNumber ||
    !matchesAscii(detail.value.url, repo + '/pulls/' + pullNumber) ||
    !['open', 'closed'].includes(detail.value.state as string)
  )
    return { kind: 'unavailable' }
  if (sameRepoHead(detail.value, grant.repository, grant.repoId) !== sha)
    return { kind: 'staleHead' }
  const checks = await getJson(
    get,
    repo + '/commits/' + sha + '/check-runs?filter=latest&per_page=10&page=1',
    PAGE_LIMIT,
    signal,
  )
  if (checks.kind !== 'json') return checks
  return projectCheckRuns(checks.value, repo, sha) ?? { kind: 'unavailable' }
}

type Budget = { pages: number; prompts: number }
type Authority = {
  focused(): boolean
  confirm(repository: string, language: GitHubLanguage, signal: AbortSignal): Promise<boolean>
}
type DocumentSession = {
  owner: object
  epoch: object
  authority: Authority
  budget: Budget
  approved: string | null
  grant: PageGrant | null
}

/** Only native consent can grant access to a public repository. */
export function createPublicGitHub(get: Get) {
  const budgets = new WeakMap<object, Budget>()
  let document: DocumentSession | undefined
  let active:
    | {
        document: DocumentSession
        requestId: string
        controller: AbortController
        network: boolean
        grant?: PageGrant
      }
    | undefined

  function revoke(scope: DocumentSession) {
    scope.approved = null
    scope.grant = null
    if (active?.document === scope) active.controller.abort()
    // Do not free the slot here: abort is a request, not proof the work has stopped.
  }

  return {
    attach(owner: object, epoch: object, authority: Authority) {
      if (document?.epoch === epoch) return
      if (document) revoke(document)
      let budget = budgets.get(owner)
      if (!budget) {
        budget = { pages: WINDOW_PAGES, prompts: WINDOW_PROMPTS }
        budgets.set(owner, budget)
      }
      document = { owner, epoch, authority, budget, approved: null, grant: null }
    },

    async read(epoch: object, input: unknown): Promise<GitHubReadResult> {
      const scope = document
      if (!scope || scope.epoch !== epoch) return { kind: 'unavailable' }
      if (!scope.authority.focused()) return { kind: 'needsMain' }
      const request = readRequest(input)
      if (!request) return { kind: 'invalid' }
      if (document !== scope) return { kind: 'unavailable' }
      if (active) return { kind: 'busy' }
      scope.grant = null
      if (scope.budget.pages < 1) return { kind: 'budget' }
      const controller = new AbortController()
      const attempt = { document: scope, requestId: request.requestId, controller, network: false }
      active = attempt
      const live = () => document === scope && active === attempt && !controller.signal.aborted
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        if (scope.approved !== request.repository) {
          scope.approved = null
          if (scope.budget.prompts < 1) return { kind: 'budget' }
          scope.budget.prompts--
          const allowed = await scope.authority.confirm(
            request.repository,
            request.language,
            controller.signal,
          )
          if (!live()) return { kind: 'unavailable' }
          if (allowed !== true) return { kind: 'notApproved' }
          if (!scope.authority.focused() || !live()) return { kind: 'needsMain' }
          scope.approved = request.repository
        }
        scope.budget.pages--
        attempt.network = true
        timeout = setTimeout(() => controller.abort(), DEADLINE_MS)
        const guardedGet: Get = (url, options) => {
          if (!live() || !scope.authority.focused() || !live())
            throw new Error('GitHub read not current')
          return get(url, options)
        }
        const outcome = await load(guardedGet, request, controller.signal)
        if (!live() || !scope.authority.focused() || !live()) return { kind: 'unavailable' }
        scope.grant = outcome.grant
        return outcome.result
      } catch {
        return { kind: 'unavailable' }
      } finally {
        if (timeout !== undefined) clearTimeout(timeout)
        if (active === attempt) active = undefined
      }
    },

    async readChecks(epoch: object, input: unknown): Promise<GitHubChecksResult> {
      const scope = document
      if (!scope || scope.epoch !== epoch) return { kind: 'unavailable' }
      if (!scope.authority.focused()) return { kind: 'needsMain' }
      const request = checkRequest(input)
      if (!request) return { kind: 'invalid' }
      if (document !== scope) return { kind: 'unavailable' }
      if (active) return { kind: 'busy' }
      const grant = scope.grant,
        sha = grant?.heads.get(request.pullNumber)
      if (
        !grant ||
        grant.requestId !== request.pageRequestId ||
        scope.approved !== grant.repository ||
        !sha
      )
        return { kind: 'unverifiedPage' }
      if (scope.budget.pages < 2) return { kind: 'budget' }
      const controller = new AbortController()
      const attempt = {
        document: scope,
        requestId: request.requestId,
        controller,
        network: true,
        grant,
      }
      active = attempt
      const live = () =>
        document === scope &&
        active === attempt &&
        !controller.signal.aborted &&
        scope.grant === grant &&
        scope.approved === grant.repository
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        scope.budget.pages -= 2
        timeout = setTimeout(() => controller.abort(), DEADLINE_MS)
        const guardedGet: Get = (url, options) => {
          if (!live() || !scope.authority.focused() || !live())
            throw Error('GitHub read not current')
          return get(url, options)
        }
        const outcome = await loadChecks(
          guardedGet,
          grant,
          request.pullNumber,
          sha,
          controller.signal,
        )
        if (!live() || !scope.authority.focused() || !live()) return { kind: 'unavailable' }
        if (outcome.kind === 'notPublic') {
          scope.grant = null
          scope.approved = null
        } else if (outcome.kind === 'staleHead') scope.grant = null
        return outcome
      } catch {
        return { kind: 'unavailable' }
      } finally {
        if (timeout !== undefined) clearTimeout(timeout)
        if (active === attempt) active = undefined
      }
    },
    cancel(epoch: object, requestId: unknown) {
      if (
        validId(requestId) &&
        document?.epoch === epoch &&
        document.grant?.requestId === requestId
      ) {
        const grant = document.grant
        document.grant = null
        if (active?.document === document && active.grant === grant) active.controller.abort()
      }
      if (active?.document.epoch === epoch && validId(requestId) && active.requestId === requestId)
        active.controller.abort()
    },

    clear(epoch: object) {
      if (document?.epoch === epoch) revoke(document)
    },

    blur(owner: object) {
      // Displaying our own native modal can blur its parent. Only abort an approved page load.
      if (active?.document.owner === owner && active.network) active.controller.abort()
    },

    detach(owner: object) {
      if (document?.owner !== owner) return
      revoke(document)
      document = undefined
    },
  }
}

export type PublicGitHub = ReturnType<typeof createPublicGitHub>
