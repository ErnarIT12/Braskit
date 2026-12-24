// Shared by RPC schemas and the actual provider adapter, without a platform dependency.
export const DRAFT_CODING_PROVIDER_ID = 'openai-draft-coding' as const
export const DRAFT_CODING_MAX_INSTRUCTION_UNITS = 1_000
export const DRAFT_CODING_MAX_TEXT_UNITS = 2_000

function visibleLiteral(text: unknown, maxUnits: number): text is string {
  return (
    typeof text === 'string' &&
    text.length <= maxUnits &&
    text.trim().length > 0 &&
    text.isWellFormed() &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}]/u.test(
      text.replace(/[ \n\t]/g, ''),
    )
  )
}

export const validDraftCodingInstruction = (text: unknown): text is string =>
  visibleLiteral(text, DRAFT_CODING_MAX_INSTRUCTION_UNITS)
export const validDraftCodingText = (text: unknown): text is string =>
  visibleLiteral(text, DRAFT_CODING_MAX_TEXT_UNITS)
