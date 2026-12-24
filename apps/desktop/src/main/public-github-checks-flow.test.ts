import type { GitHubReadRequest, GitHubChecksRequest } from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import { createPublicGitHub } from './public-github.ts'

const root = 'https://api.github.com/repos/fixture-org/example'
const sha = 'a'.repeat(40),
  otherSha = 'b'.repeat(40)
const meta = { id: 42, full_name: 'Fixture-Org/Example', private: false, visibility: 'public' }
const pull = {
  number: 7,
  title: 'Fixture PR',
  state: 'open',
  url: root + '/pulls/7',
  base: { repo: meta },
  head: { repo: meta, sha },
}
const request: GitHubReadRequest = {
  requestId: '00000000-0000-4000-8000-000000000011',
  repository: 'fixture-org/example',
  list: 'pulls',
  filter: 'open',
  page: 1,
  language: 'en',
}
const checkRequest: GitHubChecksRequest = {
  requestId: '00000000-0000-4000-8000-000000000012',
  pageRequestId: request.requestId,
  pullNumber: 7,
}
const listURL = root + '/pulls?state=open&per_page=10&page=1',
  checkURL = root + '/commits/' + sha + '/check-runs?filter=latest&per_page=10&page=1'
const row = (id: number, status = 'in_progress', conclusion: string | null = null) => ({
  id,
  head_sha: sha,
  url: root + '/check-runs/' + id,
  name: 'Build <b> ' + id,
  status,
  conclusion,
  output: { summary: 'OMITTED' },
  details_url: 'https://example.invalid/omitted',
})
function fixture() {
  let metadata: unknown = meta,
    page: unknown = [pull],
    detail: unknown = pull,
    checks: unknown = { total_count: 2, check_runs: [row(1), row(2, 'completed', 'failure')] }
  let deferred: Promise<Response> | null = null
  const get = vi.fn(async (url: string, _init: RequestInit) => {
    if (url === root) return Response.json(metadata)
    if (url === listURL) return Response.json(page)
    if (url === root + '/pulls/7') return Response.json(detail)
    if (url === checkURL) return deferred ?? Response.json(checks)
    throw Error('Unexpected fixture URL')
  })
  const confirm = vi.fn(async () => true),
    focused = vi.fn(() => true),
    service = createPublicGitHub(get),
    epoch = {},
    owner = {}
  service.attach(owner, epoch, { focused, confirm })
  return {
    get,
    service,
    epoch,
    owner,
    focused,
    confirm,
    page: () => service.read(epoch, request),
    check: (input: unknown = checkRequest) => service.readChecks(epoch, input),
    setMeta(value: unknown) {
      metadata = value
    },
    setPage(value: unknown) {
      page = value
    },
    setDetail(value: unknown) {
      detail = value
    },
    setChecks(value: unknown) {
      checks = value
    },
    defer(value: Promise<Response>) {
      deferred = value
    },
  }
}
test('only a verified listed same-repository PR may request an exact public head snapshot', async () => {
  const h = fixture()
  expect(await h.check()).toEqual({ kind: 'unverifiedPage' })
  expect(h.get).not.toHaveBeenCalled()
  expect(await h.page()).toEqual({
    kind: 'ready',
    items: [{ number: 7, title: 'Fixture PR', state: 'open', checksAvailable: true }],
    hasNext: false,
    capped: false,
  })
  const result = await h.check()
  expect(result).toEqual({
    kind: 'ready',
    headSha: sha,
    items: [
      { id: 1, name: 'Build <b> 1', status: 'in_progress', conclusion: null },
      { id: 2, name: 'Build <b> 2', status: 'completed', conclusion: 'failure' },
    ],
    total: 2,
    capped: false,
  })
  expect(h.get.mock.calls.map(([url]) => url)).toEqual([
    root,
    listURL,
    root,
    root + '/pulls/7',
    checkURL,
  ])
  expect(h.confirm).toHaveBeenCalledOnce()
  for (const [, init] of h.get.mock.calls) {
    expect(init).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    })
    expect(init.body).toBeUndefined()
    const headers = new Headers(init.headers)
    expect(headers.has('authorization')).toBe(false)
    expect(headers.has('cookie')).toBe(false)
  }
})
test.each([
  { total_count: 0, check_runs: [] },
  { total_count: 11, check_runs: Array.from({ length: 10 }, (_, i) => row(i + 1)) },
])('returns exact empty or partial snapshot without chasing more pages', async (checks) => {
  const h = fixture()
  await h.page()
  h.setChecks(checks)
  const result = await h.check()
  expect(result).toMatchObject({
    kind: 'ready',
    total: checks.total_count,
    capped: checks.total_count > 10,
  })
  if (result.kind === 'ready') expect(result.items).toHaveLength(Math.min(checks.total_count, 10))
  expect(h.get).toHaveBeenCalledTimes(5)
})
test.each([
  { total_count: 1, check_runs: [{ ...row(1), head_sha: otherSha }] },
  { total_count: 1, check_runs: [{ ...row(1), url: 'https://example.invalid/check-runs/1' }] },
  { total_count: 2, check_runs: [row(1), row(1)] },
  { total_count: 2, check_runs: [row(1)] },
  { total_count: 1, check_runs: [row(1, 'invented')] },
  { total_count: 1, check_runs: [row(1, 'completed')] },
  { total_count: 1, check_runs: [row(1, 'queued', 'success')] },
])('refuses malformed or mismatched check runs', async (checks) => {
  const h = fixture()
  await h.page()
  h.setChecks(checks)
  expect(await h.check()).toEqual({ kind: 'unavailable' })
  expect(h.get).toHaveBeenCalledTimes(5)
})
test.each([
  { ...pull, head: { repo: { ...meta, id: 43 }, sha } },
  { ...pull, head: { repo: { ...meta, private: true }, sha } },
  { ...pull, head: { repo: null, sha } },
  { ...pull, head: { repo: meta, sha: 'main' } },
])('does not grant checks for a fork, private or unverified PR head', async (item) => {
  const h = fixture()
  h.setPage([item])
  expect(await h.page()).toEqual({
    kind: 'ready',
    items: [{ number: 7, title: 'Fixture PR', state: 'open' }],
    hasNext: false,
    capped: false,
  })
  expect(await h.check()).toEqual({ kind: 'unverifiedPage' })
  expect(h.get).toHaveBeenCalledTimes(2)
})
test('wrong page, row or extra ref cannot use a grant; changing head stops before checks', async () => {
  const h = fixture()
  await h.page()
  expect(await h.check({ ...checkRequest, pullNumber: 8 })).toEqual({ kind: 'unverifiedPage' })
  expect(
    await h.check({ ...checkRequest, pageRequestId: '00000000-0000-4000-8000-000000000013' }),
  ).toEqual({ kind: 'unverifiedPage' })
  expect(await h.check({ ...checkRequest, sha })).toEqual({ kind: 'invalid' })
  expect(h.get).toHaveBeenCalledTimes(2)
  h.setDetail({ ...pull, head: { repo: meta, sha: otherSha } })
  expect(await h.check()).toEqual({ kind: 'staleHead' })
  expect(h.get.mock.calls.map(([url]) => url)).toEqual([root, listURL, root, root + '/pulls/7'])
  expect(await h.check()).toEqual({ kind: 'unverifiedPage' })
  expect(h.get).toHaveBeenCalledTimes(4)
})
test.each([
  { ...meta, id: 43 },
  { ...meta, private: true },
])('revalidates immutable public repository identity before reading PR detail', async (changed) => {
  const h = fixture()
  await h.page()
  h.setMeta(changed)
  expect(await h.check()).toEqual({ kind: changed.private ? 'notPublic' : 'staleHead' })
  expect(h.get).toHaveBeenCalledTimes(3)
  expect(await h.check()).toEqual({ kind: 'unverifiedPage' })
})
test('cancelling the listed page revokes its head grant but retains occupancy until physical work settles', async () => {
  const h = fixture()
  await h.page()
  let resolve!: (response: Response) => void
  h.defer(
    new Promise<Response>((r) => {
      resolve = r
    }),
  )
  const pending = h.check()
  await vi.waitFor(() => expect(h.get).toHaveBeenCalledTimes(5))
  h.service.cancel(h.epoch, request.requestId)
  expect(await h.check()).toEqual({ kind: 'busy' })
  expect(await h.page()).toEqual({ kind: 'busy' })
  resolve(Response.json({ total_count: 0, check_runs: [] }))
  expect(await pending).toEqual({ kind: 'unavailable' })
  expect(await h.check()).toEqual({ kind: 'unverifiedPage' })
})
test('shared original request budget bounds explicit check reads', async () => {
  const h = fixture()
  await h.page()
  for (let i = 0; i < 5; i++) expect((await h.check()).kind).toBe('ready')
  expect(await h.check()).toEqual({ kind: 'budget' })
  expect(h.get).toHaveBeenCalledTimes(17)
  expect(h.confirm).toHaveBeenCalledOnce()
})
test.each(['clear', 'detach', 'blur'] as const)(
  'retiring scope during a check ignores returned data: %s',
  async (type) => {
    const h = fixture()
    await h.page()
    let resolve!: (response: Response) => void
    h.defer(
      new Promise<Response>((r) => {
        resolve = r
      }),
    )
    const pending = h.check()
    await vi.waitFor(() => expect(h.get).toHaveBeenCalledTimes(5))
    if (type === 'clear') h.service.clear(h.epoch)
    else if (type === 'detach') h.service.detach(h.owner)
    else h.service.blur(h.owner)
    resolve(Response.json({ total_count: 0, check_runs: [] }))
    expect(await pending).toEqual({ kind: 'unavailable' })
    if (type === 'clear') expect(await h.check()).toEqual({ kind: 'unverifiedPage' })
    if (type === 'detach') expect(await h.check()).toEqual({ kind: 'unavailable' })
  },
)
