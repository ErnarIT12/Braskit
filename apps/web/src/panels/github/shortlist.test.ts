import type { GitHubItem, GitHubList, GitHubPage, GitHubReadResult } from '@braskit/contracts'
import { expect, test, vi } from 'vitest'
import {
  createGitHubShortlist,
  isShortlisted,
  SHORTLIST_LIMIT,
  taskReference,
  type View,
} from './shortlist.ts'

const item = (number: number): GitHubItem => ({ number, title: 'Task ' + number, state: 'open' })

function setup() {
  const owner = {}
  const model = createGitHubShortlist(owner)
  function load(
    items: GitHubItem[],
    list: GitHubList = 'issues',
    page: GitHubPage = 1,
    repository = 'Fixture-Org/Example',
  ): View {
    const token = {}
    const view: View = {
      owner,
      query: { repository, list, filter: 'all', page, language: 'en' },
      result: { kind: 'ready', items, hasNext: false, capped: false },
    }
    expect(model.begin(token, view.query)).toBe(true)
    expect(model.complete(token, view)).toBe(true)
    return view
  }
  return { owner, model, load }
}

test('only exact returned rows from the current page can enter a bounded local snapshot', () => {
  const { model, load } = setup()
  expect(
    model.begin(
      {},
      { repository: 'fixture-org/example', list: 'issues', filter: 'all', page: 1, language: 'en' },
    ),
  ).toBe(false)
  model.activate()
  const listener = vi.fn()
  const unsubscribe = model.subscribe(listener)
  const outside = { ...item(1), body: 'unretained fixture', html_url: 'unretained fixture URL' }
  const view = load([outside])
  expect(model.add(view, { ...outside })).toBe(false)
  expect(model.add(view, outside)).toBe(true)
  expect(model.snapshot()).toEqual([
    {
      repository: 'fixture-org/example',
      number: 1,
      list: 'issues',
      title: 'Task 1',
      state: 'open',
      stage: 'todo',
    },
  ])
  expect(model.add(view, outside)).toBe(false)
  expect(isShortlisted(model.snapshot(), view.query, outside)).toBe(true)
  const pinned = model.snapshot()[0]!
  expect(taskReference(pinned)).toBe('fixture-org/example#1')
  outside.title = 'Changed response'
  outside.state = 'closed'
  expect(pinned.title).toBe('Task 1')
  expect(pinned.state).toBe('open')
  expect(Object.isFrozen(pinned)).toBe(true)
  expect(Object.isFrozen(model.snapshot())).toBe(true)

  const sameNumber = item(1)
  const others = Array.from({ length: SHORTLIST_LIMIT }, (_, index) => item(index + 2))
  const pulls = load([sameNumber, ...others], 'pulls', 2)
  expect(model.add(view, outside)).toBe(false)
  expect(model.add(pulls, sameNumber)).toBe(true)
  for (const row of others) model.add(pulls, row)
  expect(model.snapshot()).toHaveLength(SHORTLIST_LIMIT)
  expect(model.snapshot()[1]).toMatchObject({ number: 1, list: 'pulls' })
  expect(listener).toHaveBeenCalledTimes(SHORTLIST_LIMIT)
  const stale = model.snapshot()
  expect(model.remove(pinned)).toBe(true)
  expect(model.clear(stale)).toBe(false)
  expect(model.remove(pinned)).toBe(false)
  expect(model.add(pulls, others.at(-1)!)).toBe(true)
  expect(model.snapshot()).toHaveLength(SHORTLIST_LIMIT)
  expect(model.clear(model.snapshot())).toBe(true)
  expect(model.snapshot()).toEqual([])
  unsubscribe()
  expect(model.add(pulls, sameNumber)).toBe(true)
  expect(listener).toHaveBeenCalledTimes(SHORTLIST_LIMIT + 3)
})

test('invalidation, repo replacement, lost public access and unmount fence old page tokens', () => {
  const { owner, model, load } = setup()
  model.activate()
  const first = item(1)
  const old = load([first])
  expect(model.add(old, first)).toBe(true)
  const stale = {}
  expect(model.begin(stale, old.query)).toBe(true)
  expect(model.add(old, first)).toBe(false)
  model.invalidate(false) // Changing list or filter cancels the old page only.
  expect(model.complete(stale, old)).toBe(false)
  expect(model.snapshot()).toHaveLength(1)
  const next = item(2)
  const wrongRepo = load([next], 'issues', 1, 'fixture-org/another')
  expect(model.snapshot()).toEqual([])
  expect(model.add(old, first)).toBe(false)
  expect(model.add(wrongRepo, next)).toBe(true)
  model.invalidate(true)
  expect(model.snapshot()).toEqual([])
  expect(model.add(wrongRepo, next)).toBe(false)
  const replacement = load([next], 'issues', 1, 'fixture-org/another')
  expect(model.add(replacement, next)).toBe(true)
  const pinned = model.snapshot()[0]!

  for (const result of [
    { kind: 'rateLimited' },
    { kind: 'network' },
    { kind: 'notPublic' },
  ] satisfies GitHubReadResult[]) {
    const request = {}
    expect(model.begin(request, replacement.query)).toBe(true)
    expect(model.complete(request, { ...replacement, result })).toBe(true)
    expect(model.snapshot()).toHaveLength(result.kind === 'notPublic' ? 0 : 1)
  }
  expect(model.remove(pinned)).toBe(false)
  const returned = load([next])
  expect(model.add(returned, next)).toBe(true)
  const pending = {}
  model.begin(pending, returned.query)
  model.deactivate()
  expect(model.complete(pending, returned)).toBe(false)
  expect(model.snapshot()).toEqual([])
  expect(model.add(returned, next)).toBe(false)
  model.activate()
  expect(model.complete(pending, returned)).toBe(false)
  expect(model.add(returned, next)).toBe(false)
  const wrongOwner = {}
  expect(model.begin(wrongOwner, returned.query)).toBe(true)
  expect(model.complete(wrongOwner, { ...returned, owner: {} })).toBe(false)
  model.abandon(wrongOwner)
  const good = {}
  expect(model.begin(good, returned.query)).toBe(true)
  expect(model.complete(good, { ...returned, query: { ...returned.query } })).toBe(false)
  expect(model.complete(good, { ...returned, owner })).toBe(true)
})

test('malformed identities or text never become selectable references', () => {
  const { model, load } = setup()
  model.activate()
  for (const repository of ['other/..', 'other/x\n', 'https://other.invalid/repo']) {
    const row = item(1)
    expect(model.add(load([row], 'issues', 1, repository), row)).toBe(false)
  }
  for (const row of [
    { ...item(1), number: 0 },
    { ...item(1), number: Number.MAX_SAFE_INTEGER + 1 },
    { ...item(1), title: 'x'.repeat(241) },
    { ...item(1), title: 'a\u202eb' },
  ]) {
    expect(model.add(load([row]), row)).toBe(false)
  }
  expect(model.snapshot()).toEqual([])
})

test('manual planning moves are exact local snapshot changes, never GitHub states or another task', () => {
  const { model, load } = setup()
  model.activate()
  const issue = item(1)
  const first = load([issue])
  expect(model.add(first, issue)).toBe(true)
  const pull = { ...item(1), state: 'closed' as const }
  const second = load([pull], 'pulls')
  expect(model.add(second, pull)).toBe(true)
  const initial = model.snapshot()
  const [a, b] = initial
  if (!a || !b) throw Error('Expected two different tasks')
  expect(initial.map((entry) => entry.stage)).toEqual(['todo', 'todo'])
  const changed = vi.fn()
  model.subscribe(changed)
  expect(model.move(initial, a, 'todo')).toBe(false)
  expect(model.move(initial, a, 'merged' as never)).toBe(false)
  expect(model.move(initial, { ...a }, 'done')).toBe(false)
  expect(model.move(initial, a, 'done')).toBe(true)
  expect(model.move(initial, b, 'doing')).toBe(false)
  const current = model.snapshot()
  expect(current).not.toBe(initial)
  expect(current[0]).toEqual({ ...a, stage: 'done' })
  expect(current[1]).toBe(b)
  expect(current[0]?.state).toBe('open')
  expect(initial[0]?.stage).toBe('todo')
  expect(Object.isFrozen(current)).toBe(true)
  expect(Object.isFrozen(current[0])).toBe(true)
  expect(model.move(current, a, 'doing')).toBe(false)
  expect(model.move(current, b, 'doing')).toBe(true)
  const planned = model.snapshot()
  expect(planned[1]).toEqual({ ...b, stage: 'doing', state: 'closed' })
  expect(model.move(planned, planned[0]!, 'todo')).toBe(true)
  expect(changed).toHaveBeenCalledTimes(3)
  const beforeClear = model.snapshot()
  expect(model.clear(beforeClear)).toBe(true)
  expect(model.move(beforeClear, beforeClear[0]!, 'doing')).toBe(false)
  expect(model.add(second, pull)).toBe(true)
  expect(model.snapshot()[0]?.stage).toBe('todo')
  model.invalidate(true)
  expect(model.move(beforeClear, beforeClear[1]!, 'done')).toBe(false)
  expect(model.snapshot()).toEqual([])
})
