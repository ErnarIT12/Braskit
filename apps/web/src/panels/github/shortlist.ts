import type {
  GitHubItem,
  GitHubList,
  GitHubReadRequest,
  GitHubReadResult,
} from '@braskit/contracts'

export const SHORTLIST_LIMIT = 10

export type Query = Omit<GitHubReadRequest, 'requestId'>
export type View = Readonly<{
  owner: object
  query: Query
  result: GitHubReadResult | null
  pageRequestId?: string
}>
export const PLANNING_STAGES = ['todo', 'doing', 'done'] as const
export type PlanningStage = (typeof PLANNING_STAGES)[number]
export type ShortlistedTask = Readonly<
  Pick<GitHubItem, 'number' | 'title' | 'state'> & {
    repository: string
    list: GitHubList
    stage: PlanningStage
  }
>

export function isPlanningStage(value: unknown): value is PlanningStage {
  return value === 'todo' || value === 'doing' || value === 'done'
}

const empty: readonly ShortlistedTask[] = Object.freeze([])
const OWNER = /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i
const REPO = /^[a-z0-9_.-]{1,100}$/i

export function repositoryName(value: string): string | null {
  const [owner, repo, extra] = value.split('/')
  return owner &&
    repo &&
    extra === undefined &&
    !/[^a-z0-9/_.-]/i.test(value) &&
    OWNER.test(owner) &&
    REPO.test(repo) &&
    repo !== '.' &&
    repo !== '..'
    ? value.toLowerCase()
    : null
}

export function taskReference(task: ShortlistedTask): string {
  return task.repository + '#' + task.number
}

export function isShortlisted(
  entries: readonly ShortlistedTask[],
  query: Query,
  item: GitHubItem,
): boolean {
  const repository = repositoryName(query.repository)
  return entries.some(
    (entry) =>
      entry.repository === repository && entry.list === query.list && entry.number === item.number,
  )
}

// One mounted panel; only the exact latest explicitly returned page may add a row.
// No API, clipboard, disk, layout, external link, project path, or Review handoff.
export function createGitHubShortlist(owner: object) {
  let active = false
  let pending: { token: object; query: Query } | null = null
  let page: View | null = null
  let entries = empty
  const listeners = new Set<() => void>()
  function replace(next: readonly ShortlistedTask[]) {
    if (entries === next || (entries.length === 0 && next.length === 0)) return
    entries = Object.freeze(next)
    for (const listener of listeners) listener()
  }
  function invalidate(clear: boolean) {
    pending = null
    page = null
    if (clear) replace(empty)
  }
  return {
    snapshot: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    activate() {
      active = true
    },
    deactivate() {
      active = false
      pending = null
      page = null
      entries = empty
    },
    isActive: () => active,
    invalidate,
    begin(token: object, query: Query) {
      if (!active || pending !== null) return false
      pending = { token, query }
      page = null
      const repository = repositoryName(query.repository)
      if (repository === null || entries.some((entry) => entry.repository !== repository))
        replace(empty)
      return true
    },
    abandon(token: object) {
      if (pending?.token === token) pending = null
    },
    complete(token: object, view: View) {
      if (
        !active ||
        pending?.token !== token ||
        pending.query !== view.query ||
        view.owner !== owner ||
        !view.result
      )
        return false
      pending = null
      page = view.result.kind === 'ready' && repositoryName(view.query.repository) ? view : null
      // A previously public repository can become private. Do not keep its old shortlist.
      if (
        view.result.kind === 'notPublic' ||
        view.result.kind === 'notApproved' ||
        view.result.kind === 'needsMain'
      )
        replace(empty)
      return true
    },
    add(view: View, item: GitHubItem): boolean {
      if (
        !active ||
        page !== view ||
        view.result?.kind !== 'ready' ||
        !view.result.items.includes(item) ||
        entries.length >= SHORTLIST_LIMIT ||
        isShortlisted(entries, view.query, item)
      )
        return false
      const repository = repositoryName(view.query.repository)
      if (
        repository === null ||
        (view.query.list !== 'issues' && view.query.list !== 'pulls') ||
        entries.some((entry) => entry.repository !== repository) ||
        !Number.isSafeInteger(item.number) ||
        item.number < 1 ||
        typeof item.title !== 'string' ||
        item.title.length === 0 ||
        item.title.length > 240 ||
        /[\p{Cc}\p{Cf}]/u.test(item.title) ||
        (item.state !== 'open' && item.state !== 'closed')
      )
        return false
      // A display-only entry: do not retain the response object or any additional fields.
      replace([
        ...entries,
        Object.freeze({
          repository,
          list: view.query.list,
          number: item.number,
          title: item.title,
          state: item.state,
          stage: 'todo',
        }),
      ])
      return true
    },
    // Planning is local to this exact selected snapshot. Never alter the recorded GitHub state.
    move(origin: readonly ShortlistedTask[], item: ShortlistedTask, stage: PlanningStage) {
      if (
        !active ||
        origin !== entries ||
        !entries.includes(item) ||
        !isPlanningStage(stage) ||
        item.stage === stage
      )
        return false
      replace(entries.map((entry) => (entry === item ? Object.freeze({ ...entry, stage }) : entry)))
      return true
    },
    remove(item: ShortlistedTask) {
      if (!active || !entries.includes(item)) return false
      replace(entries.filter((entry) => entry !== item))
      return true
    },
    clear(origin: readonly ShortlistedTask[]) {
      if (!active || origin !== entries || entries.length === 0) return false
      replace(empty)
      return true
    },
  }
}
