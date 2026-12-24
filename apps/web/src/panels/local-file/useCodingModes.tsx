import { useCallback, useRef } from 'react'
import type { CodingPanelProps } from './draft-coding-common.ts'
import { useDraftCoding } from './useDraftCoding.tsx'
import { useParallelDraftCoding } from './useParallelDraftCoding.tsx'
import type { PrivateReplacementTarget } from './useReplacementTarget.tsx'

/** One synchronous local editor grant across both coding modes, not two competing editors. */
export function useCodingModes(props: CodingPanelProps) {
  const active = useRef<object | null>(null)
  function createTarget(button: HTMLButtonElement): PrivateReplacementTarget | null {
    if (active.current) return null
    const lease = {}
    active.current = lease
    let target: PrivateReplacementTarget | null
    try {
      target = props.createTarget(button)
    } catch {
      target = null
    }
    if (!target || active.current !== lease) {
      if (active.current === lease) active.current = null
      target?.retire()
      return null
    }
    const captured = target
    return {
      selection: captured.selection,
      permits: () => active.current === lease && captured.permits(),
      prepare: (replacement) => (active.current === lease ? captured.prepare(replacement) : null),
      retire() {
        if (active.current === lease) active.current = null
        captured.retire()
      },
    }
  }
  const solo = useDraftCoding({ ...props, createTarget })
  const pair = useParallelDraftCoding({ ...props, createTarget })
  const retireSolo = solo.retire
  const retirePair = pair.retire
  const retire = useCallback(() => {
    active.current = null
    retireSolo()
    retirePair()
  }, [retireSolo, retirePair])
  return {
    retire,
    selectionChanged() {
      solo.selectionChanged()
      pair.selectionChanged()
    },
    controls: (
      <>
        {!pair.active && solo.controls}
        {!solo.active && pair.controls}
      </>
    ),
    content: (
      <>
        {!pair.active && solo.content}
        {!solo.active && pair.content}
      </>
    ),
  }
}
