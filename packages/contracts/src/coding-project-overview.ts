import { z } from 'zod'
import { DraftCodingStatus } from './draft-coding.ts'
import { ParallelDraftCodingStatus } from './parallel-draft-coding.ts'
import { ProjectId } from './projects.ts'
import { defineMethod } from './rpc.ts'

export const CODING_PROJECT_OVERVIEW_LIMIT = 8
const projectIds = z
  .array(ProjectId)
  .min(1)
  .max(CODING_PROJECT_OVERVIEW_LIMIT)
  .refine((ids) => new Set(ids).size === ids.length)
export const CodingProjectOverviewInput = z.strictObject({ projectIds })
export type CodingProjectOverviewInput = z.infer<typeof CodingProjectOverviewInput>

export const CodingProjectOverviewRow = z.discriminatedUnion('kind', [
  z.strictObject({
    projectId: ProjectId,
    kind: z.literal('reported'),
    single: DraftCodingStatus,
    parallel: ParallelDraftCodingStatus,
  }),
  z.strictObject({ projectId: ProjectId, kind: z.literal('unavailable') }),
])
export type CodingProjectOverviewRow = z.infer<typeof CodingProjectOverviewRow>

export const CodingProjectOverview = z.strictObject({
  rows: z
    .array(CodingProjectOverviewRow)
    .min(1)
    .max(CODING_PROJECT_OVERVIEW_LIMIT)
    .refine((rows) => new Set(rows.map((row) => row.projectId)).size === rows.length),
})
export type CodingProjectOverview = z.infer<typeof CodingProjectOverview>

// RPC schemas cannot express a result's equality to its particular request.
// Callers must additionally check the exact ordered set before displaying it.
export function codingProjectOverviewMatchesRequest(
  input: { readonly projectIds: readonly string[] },
  result: { readonly rows: readonly { projectId: string }[] },
): boolean {
  return (
    input.projectIds.length >= 1 &&
    input.projectIds.length <= CODING_PROJECT_OVERVIEW_LIMIT &&
    new Set(input.projectIds).size === input.projectIds.length &&
    result.rows.length === input.projectIds.length &&
    result.rows.every((row, index) => row.projectId === input.projectIds[index])
  )
}

export const getCodingProjectOverview = defineMethod({
  name: 'draftCoding.projectOverview',
  scope: 'read',
  replay: false,
  params: CodingProjectOverviewInput,
  result: CodingProjectOverview,
})
