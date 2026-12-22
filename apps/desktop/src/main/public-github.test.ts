import type { GitHubReadRequest } from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import { createPublicGitHub } from './public-github.ts'

const request: GitHubReadRequest = {
  requestId: '00000000-0000-4000-8000-000000000001',
  repository: 'Fixture-Org/Example',
  list: 'issues',
  filter: 'open',
  page: 1,
  language: 'en',
}
const root = 'https://api.github.com/repos/fixture-org/example'
const meta = { full_name: 'Fixture-Org/Example', private: false, visibility: 'public' }
const item = { number: 1, title: 'Fixture title', state: 'open' }
const issue = { ...item, repository_url: root }
const headers = { 'content-type': 'application/json; charset=utf-8' }

function json(data: unknown) {
  return new Response(JSON.stringify(data), { headers })
}

function permit(get: Parameters<typeof createPublicGitHub>[0]) {
  const github = createPublicGitHub(get)
  const epoch = {}
  github.attach({}, epoch, { focused: () => true, confirm: async () => true })
  return (input: unknown) => github.read(epoch, input)
}

test('uses fixed anonymous GETs and returns allowlisted rows', async () => {
  const pages = [
    { ...issue, html_url: 'private fixture URL', body: 'private fixture text', user: { id: 8 } },
    { number: 2, repository_url: root, pull_request: { url: 'discarded' } },
  ]
  const get = vi.fn(async (url: string, _init: RequestInit) =>
    url === root ? json(meta) : json(pages),
  )
  const read = permit(get)
  expect(await read(request)).toEqual({
    kind: 'ready',
    items: [item],
    hasNext: false,
    capped: false,
  })
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    root,
    root + '/issues?state=open&per_page=10&page=1',
  ])
  for (const [, init] of get.mock.calls) {
    expect(init).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Braskit',
      },
    })
    const sent = new Headers(init.headers)
    expect(sent.has('authorization')).toBe(false)
    expect(sent.has('cookie')).toBe(false)
    expect(init.body).toBe(undefined)
  }
})

test('rejects malformed repository identities and queries without starting a request', async () => {
  const get = vi.fn(async () => json(meta))
  const read = permit(get)
  const bad = [
    { ...request, repository: ' fixture-org/example' },
    { ...request, repository: 'fixture-org\n/example' },
    { ...request, repository: 'fixture-org/example\n' },
    { ...request, repository: 'fixture-org/..' },
    { ...request, repository: 'fixture-org/example?next=1' },
    { ...request, repository: 'https://example.invalid/repo' },
    { ...request, page: 4 },
    { ...request, requestId: request.requestId + '\n' },
    { ...request, filter: 'updated' },
    { ...request, language: 'unknown' },
    { ...request, url: root },
    null,
  ]
  for (const input of bad) expect(await read(input)).toEqual({ kind: 'invalid' })
  expect(get).not.toHaveBeenCalled()
})

test('rechecks public metadata and rejects missing or mismatched identities', async () => {
  const get = vi.fn(async () => json(meta))
  const read = permit(get)
  for (const response of [
    { ...meta, private: true },
    { ...meta, visibility: 'internal' },
    { ...meta, full_name: 'Elsewhere/Example' },
    { ...meta, visibility: undefined },
  ]) {
    get.mockResolvedValueOnce(json(response))
    expect(await read(request)).toEqual({ kind: 'notPublic' })
  }
  expect(get).toHaveBeenCalledTimes(4)
})

test('paginates mixed issue pages and caps requests to three pages', async () => {
  const onlyPulls = Array.from({ length: 10 }, (_, index) => ({
    number: index + 1,
    repository_url: root,
    pull_request: {},
  }))
  const get = vi.fn(async (url: string, _init: RequestInit) =>
    url === root ? json(meta) : json(onlyPulls),
  )
  const read = permit(get)
  expect(await read({ ...request, page: 2 })).toEqual({
    kind: 'ready',
    items: [],
    hasNext: true,
    capped: false,
  })
  expect(await read({ ...request, page: 3 })).toEqual({
    kind: 'ready',
    items: [],
    hasNext: false,
    capped: true,
  })
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    root,
    root + '/issues?state=open&per_page=10&page=2',
    root,
    root + '/issues?state=open&per_page=10&page=3',
  ])
})

test('reads the PR state without inferring or disclosing merge details', async () => {
  const closed = { ...item, state: 'closed', url: root + '/pulls/1', merged_at: 'fixture' }
  const get = vi.fn(async (url: string, _init: RequestInit) =>
    url === root ? json(meta) : json([closed]),
  )
  const read = permit(get)
  expect(await read({ ...request, list: 'pulls', filter: 'closed' })).toEqual({
    kind: 'ready',
    items: [{ ...item, state: 'closed' }],
    hasNext: false,
    capped: false,
  })
  expect(get.mock.calls[1]?.[0]).toBe(root + '/pulls?state=closed&per_page=10&page=1')
})

test('classifies rate limits and failures without exposing raw errors', async () => {
  const get = vi.fn(async () => json(meta))
  const read = permit(get)
  get.mockResolvedValueOnce(new Response('discarded', { status: 429 }))
  expect(await read(request)).toEqual({ kind: 'rateLimited' })
  get.mockResolvedValueOnce(
    new Response('discarded', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
  )
  expect(await read(request)).toEqual({ kind: 'rateLimited' })
  get.mockResolvedValueOnce(Response.redirect('https://example.invalid/elsewhere'))
  expect(await read(request)).toEqual({ kind: 'unavailable' })
  get.mockRejectedValueOnce(new Error('private fixture diagnostic'))
  expect(await read(request)).toEqual({ kind: 'network' })
  expect(get).toHaveBeenCalledTimes(4)
})

test('rejects oversized promised or streamed bytes before using metadata', async () => {
  const get = vi.fn(async () => json(meta))
  const read = permit(get)
  get.mockResolvedValueOnce(
    new Response(JSON.stringify(meta), { headers: { ...headers, 'content-length': '131073' } }),
  )
  expect(await read(request)).toEqual({ kind: 'unavailable' })
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(131073))
      controller.close()
    },
  })
  get.mockResolvedValueOnce(new Response(stream, { headers }))
  expect(await read(request)).toEqual({ kind: 'unavailable' })
  expect(get).toHaveBeenCalledTimes(2)
})

test('does not publish a returned issue or PR addressed to a different repository', async () => {
  const other = 'https://api.github.com/repos/other-fixture/example'
  const read = permit(async (url) => {
    if (url === root) return json(meta)
    return url.includes('/pulls?')
      ? json([{ ...item, url: other + '/pulls/1' }])
      : json([{ ...issue, repository_url: other }])
  })
  expect(await read(request)).toEqual({ kind: 'unavailable' })
  expect(await read({ ...request, list: 'pulls' })).toEqual({ kind: 'unavailable' })
})

test('requires focused native approval for the exact repository first', async () => {
  const get = vi.fn(async (url: string, _init: RequestInit) =>
    url === root ? json(meta) : json([issue]),
  )
  const approval = Promise.withResolvers<boolean>()
  const confirm = vi.fn(async () => false)
  let focus = false
  const github = createPublicGitHub(get)
  const epoch = {}
  expect(await github.read(epoch, request)).toEqual({ kind: 'unavailable' })
  github.attach({}, epoch, { focused: () => focus, confirm })
  expect(await github.read(epoch, request)).toEqual({ kind: 'needsMain' })
  expect(confirm).not.toHaveBeenCalled()
  focus = true
  expect(await github.read(epoch, request)).toEqual({ kind: 'notApproved' })
  expect(get).not.toHaveBeenCalled()

  confirm.mockReturnValueOnce(approval.promise)
  const pending = github.read(epoch, { ...request, language: 'ru' })
  expect(get).not.toHaveBeenCalled()
  approval.resolve(true)
  expect((await pending).kind).toBe('ready')
  expect(confirm.mock.calls[1]?.slice(0, 2)).toEqual(['fixture-org/example', 'ru'])
  expect((await github.read(epoch, { ...request, page: 2 })).kind).toBe('ready')
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(get).toHaveBeenCalledTimes(4)
  github.clear(epoch)
  expect(await github.read(epoch, request)).toEqual({ kind: 'notApproved' })
  expect(await github.read(epoch, request)).toEqual({ kind: 'budget' })
  expect(get).toHaveBeenCalledTimes(4)
})

test('cancellation aborts the owner but does not free the unsettled network slot', async () => {
  const pending = Promise.withResolvers<Response>()
  const get = vi.fn(async (url: string, _init: RequestInit) =>
    url === root ? json(meta) : json([issue]),
  )
  get.mockReturnValueOnce(pending.promise)
  const confirm = async () => true
  const github = createPublicGitHub(get)
  const owner = {}
  const epoch = {}
  github.attach(owner, epoch, { focused: () => true, confirm })
  const first = github.read(epoch, request)
  await Promise.resolve()
  const signal = get.mock.calls[0]?.[1].signal
  expect(signal?.aborted).toBe(false)
  github.cancel({}, request.requestId)
  github.cancel(epoch, '00000000-0000-4000-8000-000000000009')
  expect(signal?.aborted).toBe(false)
  github.cancel(epoch, request.requestId)
  expect(signal?.aborted).toBe(true)
  expect(await github.read(epoch, request)).toEqual({ kind: 'busy' })
  pending.resolve(json(meta))
  expect(await first).toEqual({ kind: 'unavailable' })
  expect((await github.read(epoch, request)).kind).toBe('ready')
  expect(get).toHaveBeenCalledTimes(3)
})

test('a new document needs its own approval; reload cannot replenish a window budget', async () => {
  const get = vi.fn(async (url: string, _init: RequestInit) =>
    url === root ? json(meta) : json([issue]),
  )
  const github = createPublicGitHub(get)
  const confirm = vi.fn(async () => true)
  const authority = { focused: () => true, confirm }
  const owner = {}
  const first = {}
  const second = {}
  github.attach(owner, first, authority)
  expect((await github.read(first, request)).kind).toBe('ready')
  github.detach(owner)
  github.attach(owner, second, authority)
  expect(await github.read(first, request)).toEqual({ kind: 'unavailable' })
  for (let index = 0; index < 11; index++) {
    expect((await github.read(second, request)).kind).toBe('ready')
  }
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(get).toHaveBeenCalledTimes(24)
  const third = {}
  github.attach(owner, third, authority)
  expect(await github.read(third, request)).toEqual({ kind: 'budget' })
  expect(get).toHaveBeenCalledTimes(24)
  expect(confirm).toHaveBeenCalledTimes(2)
})

test('a superseded confirmation cannot authorize reads or release the slot', async () => {
  const pending = Promise.withResolvers<boolean>()
  const get = vi.fn(async (url: string, _init: RequestInit) =>
    url === root ? json(meta) : json([issue]),
  )
  const github = createPublicGitHub(get)
  const confirm = vi.fn(() => pending.promise)
  const owner = {}
  const first = {}
  github.attach(owner, first, { focused: () => true, confirm })
  const old = github.read(first, request)
  const current = {}
  github.attach(owner, current, { focused: () => true, confirm: async () => true })
  expect(await github.read(current, request)).toEqual({ kind: 'busy' })
  pending.resolve(true)
  expect(await old).toEqual({ kind: 'unavailable' })
  expect(get).not.toHaveBeenCalled()
  expect((await github.read(current, request)).kind).toBe('ready')
})

test('rechecks focus before both guarded upstream calls', async () => {
  let focused = true
  const get = vi.fn(async () => {
    focused = false
    return json(meta)
  })
  const github = createPublicGitHub(get)
  const epoch = {}
  github.attach({}, epoch, { focused: () => focused, confirm: async () => true })
  expect(await github.read(epoch, request)).toEqual({ kind: 'unavailable' })
  expect(get).toHaveBeenCalledTimes(1)
})

test('a foreign PR in a raw issue page cannot influence its pagination', async () => {
  const raw = Array.from({ length: 10 }, () => ({
    repository_url: 'https://api.github.com/repos/elsewhere-fixture/example',
    pull_request: {},
  }))
  const read = permit(async (url) => (url === root ? json(meta) : json(raw)))
  expect(await read(request)).toEqual({ kind: 'unavailable' })
})

test('root blur preserves its own pending modal but aborts an approved network phase', async () => {
  const decision = Promise.withResolvers<boolean>()
  const pending = Promise.withResolvers<Response>()
  const get = vi.fn(async (_url: string, _init: RequestInit) => pending.promise)
  const github = createPublicGitHub(get)
  const owner = {}
  const epoch = {}
  const confirm = vi.fn((_repo: string, _lang: string, _signal: AbortSignal) => decision.promise)
  github.attach(owner, epoch, { focused: () => true, confirm })
  const action = github.read(epoch, request)
  github.blur(owner)
  expect(confirm.mock.calls[0]?.[2].aborted).toBe(false)
  expect(get).not.toHaveBeenCalled()
  decision.resolve(true)
  await Promise.resolve()
  const signal = get.mock.calls[0]?.[1].signal
  expect(signal?.aborted).toBe(false)
  github.blur({})
  expect(signal?.aborted).toBe(false)
  github.blur(owner)
  expect(signal?.aborted).toBe(true)
  expect(await github.read(epoch, request)).toEqual({ kind: 'busy' })
  pending.resolve(json(meta))
  expect(await action).toEqual({ kind: 'unavailable' })
  expect(get).toHaveBeenCalledTimes(1)
})
