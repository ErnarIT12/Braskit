import { z } from 'zod'
import { ProjectId } from './projects.ts'
import { defineMethod } from './rpc.ts'

import {
  DRAFT_CODING_MAX_INSTRUCTION_UNITS,
  DRAFT_CODING_MAX_TEXT_UNITS,
  validDraftCodingInstruction,
  validDraftCodingText,
} from './draft-coding-limits.ts'

// Deliberately separate from ProviderId and ordinary durable AgentSession commands.
export * from './draft-coding-limits.ts'

// Match the local draft's displayed selection semantics. Never normalize or trim a proposal.
export const DraftCodingInstruction = z
  .string()
  .max(DRAFT_CODING_MAX_INSTRUCTION_UNITS)
  .refine(validDraftCodingInstruction)
export const DraftCodingText = z
  .string()
  .max(DRAFT_CODING_MAX_TEXT_UNITS)
  .refine(validDraftCodingText)
export const DraftCodingRunRef = z.strictObject({ runId: z.uuid() })
export const DraftCodingStartInput = DraftCodingRunRef.extend({
  projectId: ProjectId,
  sequence: z.int().positive().max(Number.MAX_SAFE_INTEGER),
  acknowledged: z.literal(true),
  instruction: DraftCodingInstruction,
  approvedText: DraftCodingText,
})
export type DraftCodingStartInput = z.infer<typeof DraftCodingStartInput>

export const DraftCodingProposal = z
  .strictObject({ oldText: DraftCodingText, newText: DraftCodingText })
  .refine(({ oldText, newText }) => oldText !== newText)
export type DraftCodingProposal = z.infer<typeof DraftCodingProposal>

export const getDraftCodingAvailability = defineMethod({
  name: 'draftCoding.availability',
  scope: 'read',
  replay: false,
  params: z.strictObject({}),
  result: z.strictObject({ configured: z.boolean() }),
})

export const startDraftCoding = defineMethod({
  name: 'draftCoding.start',
  scope: 'write',
  replay: false,
  params: DraftCodingStartInput,
  result: DraftCodingRunRef.extend({ kind: z.literal('read_requested') }),
})

export const advanceDraftCoding = defineMethod({
  name: 'draftCoding.advance',
  scope: 'write',
  replay: false,
  params: DraftCodingRunRef,
  result: DraftCodingRunRef.extend({
    kind: z.literal('proposal'),
    oldText: DraftCodingText,
    newText: DraftCodingText,
  }).refine(({ oldText, newText }) => oldText !== newText),
})

export const cancelDraftCoding = defineMethod({
  name: 'draftCoding.cancel',
  scope: 'write',
  replay: false,
  params: DraftCodingRunRef,
  result: z.strictObject({ cancelled: z.boolean() }),
})

// A current, owner-scoped snapshot only. No receipt, history, content or billing data.
export const DraftCodingStatus = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('unavailable') }),
  z.strictObject({
    kind: z.literal('active'),
    phase: z.enum(['begin', 'awaiting', 'propose']),
  }),
  z.strictObject({ kind: z.literal('draining') }),
])
export type DraftCodingStatus = z.infer<typeof DraftCodingStatus>

export const getDraftCodingStatus = defineMethod({
  name: 'draftCoding.status',
  scope: 'read',
  replay: false,
  params: z.strictObject({ projectId: ProjectId }),
  result: DraftCodingStatus,
})
