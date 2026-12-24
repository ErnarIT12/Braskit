import type {
  GitHubChecksResult,
  GitHubCheckRun,
  GitHubCheckStatus,
  GitHubCheckConclusion,
} from '@braskit/contracts'

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function matchesAscii(value: unknown, expected: string): boolean {
  return (
    typeof value === 'string' &&
    value.length === expected.length &&
    !/[^\x21-\x7e]/u.test(value) &&
    value.toLowerCase() === expected
  )
}
export const positiveId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
export function repoIdentity(data: unknown): number | null {
  return record(data) && positiveId(data.id) ? data.id : null
}
export function sameRepoHead(
  row: Record<string, unknown>,
  repository: string,
  repoId: number | null,
): string | null {
  if (repoId === null || row.state !== 'open' || !record(row.base) || !record(row.head)) return null
  const same = (repo: unknown) =>
    record(repo) &&
    repo.id === repoId &&
    repo.private === false &&
    matchesAscii(repo.full_name, repository)
  return same(row.base.repo) &&
    same(row.head.repo) &&
    typeof row.head.sha === 'string' &&
    /^[0-9a-f]{40}$/.test(row.head.sha)
    ? row.head.sha
    : null
}
const statuses: readonly GitHubCheckStatus[] = [
  'queued',
  'in_progress',
  'completed',
  'waiting',
  'requested',
  'pending',
]
const conclusions: readonly GitHubCheckConclusion[] = [
  'success',
  'failure',
  'neutral',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'stale',
  'startup_failure',
]
export const CHECK_LIMIT = 10
export function projectCheckRuns(
  value: unknown,
  repo: string,
  headSha: string,
): GitHubChecksResult | null {
  if (
    !record(value) ||
    typeof value.total_count !== 'number' ||
    !Number.isSafeInteger(value.total_count) ||
    value.total_count < 0 ||
    !Array.isArray(value.check_runs) ||
    value.check_runs.length !== Math.min(value.total_count, CHECK_LIMIT)
  )
    return null
  const items: GitHubCheckRun[] = [],
    ids = new Set<number>()
  for (const row of value.check_runs) {
    if (
      !record(row) ||
      !positiveId(row.id) ||
      ids.has(row.id) ||
      row.head_sha !== headSha ||
      !matchesAscii(row.url, repo + '/check-runs/' + row.id) ||
      typeof row.name !== 'string' ||
      !statuses.includes(row.status as GitHubCheckStatus) ||
      !(row.conclusion === null || conclusions.includes(row.conclusion as GitHubCheckConclusion)) ||
      (row.status === 'completed') !== (row.conclusion !== null)
    )
      return null
    const name = row.name
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .trim()
      .slice(0, 160)
      .toWellFormed()
    if (!name) return null
    ids.add(row.id)
    items.push({
      id: row.id,
      name,
      status: row.status as GitHubCheckStatus,
      conclusion: row.conclusion as GitHubCheckConclusion | null,
    })
  }
  return {
    kind: 'ready',
    headSha,
    items,
    total: value.total_count,
    capped: value.total_count > CHECK_LIMIT,
  }
}
