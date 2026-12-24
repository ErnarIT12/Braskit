import { z } from 'zod'
import { DraftCodingInstruction, DraftCodingStageUsage, DraftCodingText } from './draft-coding.ts'
import { ProjectId } from './projects.ts'
import { defineMethod } from './rpc.ts'

// Exactly two isolated, explicitly approved workers reading the same bounded literal.
// Slot is positional and stable; no provider, path, model, agent session or account input.
export const ParallelDraftCodingSlot = z.enum(['a', 'b'])
export type ParallelDraftCodingSlot = z.infer<typeof ParallelDraftCodingSlot>
const group = z.strictObject({ groupId: z.uuid() })
const task = z.strictObject({
  instruction: DraftCodingInstruction,
  acknowledged: z.literal(true),
})
export const ParallelDraftCodingStartInput = group
  .extend({
    projectId: ProjectId,
    sequence: z.int().positive().max(Number.MAX_SAFE_INTEGER),
    approvedText: DraftCodingText,
    tasks: z.tuple([task, task]),
  })
  .refine(({ tasks }) => tasks[0].instruction.trim() !== tasks[1].instruction.trim())
export type ParallelDraftCodingStartInput = z.infer<typeof ParallelDraftCodingStartInput>

// A missing/malformed measurement may not poison an otherwise valid stage result.
// The separately exported DraftCodingStageUsage schema remains strict.
const usage = DraftCodingStageUsage.catch({ kind: 'unavailable' })
export const ParallelDraftCodingWorkerResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('read_requested'), usage }),
  z.strictObject({ kind: z.literal('unavailable') }),
])
export type ParallelDraftCodingWorkerResult = z.infer<typeof ParallelDraftCodingWorkerResult>
export const ParallelDraftCodingStartResult = group.extend({
  workers: z.tuple([ParallelDraftCodingWorkerResult, ParallelDraftCodingWorkerResult]),
})
export type ParallelDraftCodingStartResult = z.infer<typeof ParallelDraftCodingStartResult>

export const ParallelDraftCodingAdvanceInput = group.extend({ slot: ParallelDraftCodingSlot })
export type ParallelDraftCodingAdvanceInput = z.infer<typeof ParallelDraftCodingAdvanceInput>
export const ParallelDraftCodingAdvanceResult = ParallelDraftCodingAdvanceInput.extend({
  oldText: DraftCodingText,
  newText: DraftCodingText,
  usage,
}).refine(({ oldText, newText }) => oldText !== newText)
export type ParallelDraftCodingAdvanceResult = z.infer<typeof ParallelDraftCodingAdvanceResult>
export const ParallelDraftCodingCancelInput = group.extend({ slot: z.enum(['a', 'b', 'all']) })
export type ParallelDraftCodingCancelInput = z.infer<typeof ParallelDraftCodingCancelInput>

export const ParallelDraftCodingWorkerPhase = z.enum([
  'begin',
  'awaiting',
  'propose',
  'draining',
  'unavailable',
  'proposal_ready',
  'cancelled',
])
export type ParallelDraftCodingWorkerPhase = z.infer<typeof ParallelDraftCodingWorkerPhase>
export const ParallelDraftCodingStatus = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('unavailable') }),
  z.strictObject({
    kind: z.literal('active'),
    workers: z.tuple([ParallelDraftCodingWorkerPhase, ParallelDraftCodingWorkerPhase]),
  }),
])
export type ParallelDraftCodingStatus = z.infer<typeof ParallelDraftCodingStatus>

export const getParallelDraftCodingAvailability = defineMethod({
  name: 'draftCoding.parallelAvailability',
  scope: 'read',
  replay: false,
  params: z.strictObject({}),
  result: z.strictObject({ configured: z.boolean() }),
})
export const startParallelDraftCoding = defineMethod({
  name: 'draftCoding.parallelStart',
  scope: 'write',
  replay: false,
  params: ParallelDraftCodingStartInput,
  result: ParallelDraftCodingStartResult,
})
export const advanceParallelDraftCoding = defineMethod({
  name: 'draftCoding.parallelAdvance',
  scope: 'write',
  replay: false,
  params: ParallelDraftCodingAdvanceInput,
  result: ParallelDraftCodingAdvanceResult,
})
export const cancelParallelDraftCoding = defineMethod({
  name: 'draftCoding.parallelCancel',
  scope: 'write',
  replay: false,
  params: ParallelDraftCodingCancelInput,
  result: z.strictObject({ cancelled: z.boolean() }),
})
export const getParallelDraftCodingStatus = defineMethod({
  name: 'draftCoding.parallelStatus',
  scope: 'read',
  replay: false,
  params: z.strictObject({ projectId: ProjectId }),
  result: ParallelDraftCodingStatus,
})

export const MAX_PARALLEL_DRAFT_CODING_GROUPS = 2
export const ParallelDraftCodingProjectCapacity = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unavailable') }),
  z.strictObject({
    kind: z.literal('configured'),
    maxGroups: z.union([z.literal(1), z.literal(2)]),
  }),
])
export type ParallelDraftCodingProjectCapacity = z.infer<typeof ParallelDraftCodingProjectCapacity>
export const getParallelDraftCodingProjectCapacity = defineMethod({
  name: 'draftCoding.parallelProjectCapacity',
  scope: 'read',
  replay: false,
  params: z.strictObject({}),
  result: ParallelDraftCodingProjectCapacity,
})
