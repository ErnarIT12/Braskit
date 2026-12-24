import type { LiteralMatch } from './find-literal.ts'
export type Draft = { id: number; original: string; draft: string }
type Chosen = { file: Draft; element: HTMLTextAreaElement; match: LiteralMatch }
export type View = {
  open: boolean
  query: string
  replacement: string
  chosen: Chosen | null
  feedback: 'invalid' | 'limit' | 'lineBreaks' | 'select' | 'replaced' | 'unchanged' | null
}
export type PendingFindFocus = {
  view: View
  intent: object
  scopeId: number
  file: Draft
  origin: Element | null
}
export const resetView = (): View => ({
  open: false,
  query: '',
  replacement: '',
  chosen: null,
  feedback: null,
})
