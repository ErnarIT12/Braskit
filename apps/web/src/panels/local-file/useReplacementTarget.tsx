import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import {
  textareaDisplayValue,
  type HandoffTicket,
  type TextSelection,
} from '../../review-handoff/model.ts'
import {
  proposeReplacement,
  selectedReplacementText,
} from '../../review-handoff/replacement-model.ts'
import { useHandoffScope } from '../../review-handoff/scope.ts'

type File = { id: number; name: string; draft: string }
type Armed<T extends File> = {
  epoch: number
  file: T
  element: HTMLTextAreaElement
  ticket: HandoffTicket
  selection: TextSelection
  unbind: (() => void) | null
}
type Undo<T extends File> = {
  epoch: number
  file: T
  previous: string
  element: HTMLTextAreaElement
  ticket: HandoffTicket
}
const wrap = 'h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere'

function visible(element: HTMLElement): boolean {
  if (
    !element.isConnected ||
    element.ownerDocument !== window.document ||
    element.closest('[hidden]')
  )
    return false
  if (typeof element.checkVisibility === 'function')
    return element.checkVisibility({ visibilityProperty: true })
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    )
      return false
  }
  return true
}

/** Explicit one-shot authorization for an exact local selection, never a file or path capability. */
export function useReplacementTarget<T extends File>({
  source,
  ordinal,
  sourceLive,
  draftRef,
  root,
  location,
  replace,
  retireForward,
}: {
  source: T | null
  ordinal: number
  sourceLive(file: T): boolean
  draftRef: RefObject<HTMLTextAreaElement | null>
  root: RefObject<HTMLElement | null>
  location: PanelWindowLocation | undefined
  replace(file: T, draft: string): T | null
  retireForward(): void
}) {
  const { t } = useTranslation()
  const { handoff, authority, projectId, client } = useHandoffScope(location, draftRef)
  const epoch = useRef(0)
  const chooser = useRef<HTMLButtonElement>(null)
  const undoButton = useRef<HTMLButtonElement>(null)
  const held = useRef<Armed<T> | null>(null)
  const undoHeld = useRef<Undo<T> | null>(null)
  const [armed, setArmed] = useState<Armed<T> | null>(null)
  const [undo, setUndo] = useState<Undo<T> | null>(null)
  const [unavailable, setUnavailable] = useState(false)

  // Taking the local permission is silent; broker listeners must not run between
  // the final source/target checks and a committed local mutation.
  const takeTarget = useCallback(() => {
    const item = held.current
    held.current = null
    return item
  }, [])
  const disarm = useCallback(() => {
    const item = takeTarget()
    setArmed(null)
    setUnavailable(false)
    item?.unbind?.()
  }, [takeTarget])
  const retire = useCallback(() => {
    undoHeld.current = null
    setUndo(null)
    disarm()
  }, [disarm])

  useLayoutEffect(() => {
    retire()
    const offAuthority = authority.subscribe(retire)
    const retireExpired = () => {
      if (!handoff?.matches(projectId, client) || !handoff.replacement.matches(projectId, client))
        retire()
    }
    const offBroker = handoff?.subscribe(retireExpired)
    const offReplacement = handoff?.replacement.subscribe(retireExpired)
    return () => {
      offAuthority()
      offBroker?.()
      offReplacement?.()
      undoHeld.current = null
      takeTarget()?.unbind?.()
    }
  }, [authority, handoff, projectId, client, retire, takeTarget])

  useLayoutEffect(() => {
    if (held.current && held.current.file !== source) disarm()
    if (undoHeld.current && undoHeld.current.file !== source) {
      undoHeld.current = null
      setUndo(null)
    }
  }, [source, disarm])

  function current(item: Pick<Armed<T>, 'file' | 'element' | 'ticket'>) {
    return (
      authority.permits(item.ticket) &&
      handoff?.matches(projectId, client) === true &&
      handoff.replacement.matches(projectId, client) &&
      sourceLive(item.file) &&
      draftRef.current === item.element &&
      visible(item.element) &&
      item.element.value === textareaDisplayValue(item.file.draft)
    )
  }

  function exactSelection(item: Armed<T>) {
    const { element, selection, file } = item
    return (
      element.selectionStart === selection.start &&
      element.selectionEnd === selection.end &&
      selectedReplacementText(file.draft, element.value, selection.start, selection.end)?.text ===
        selection.text
    )
  }

  function selectionChanged() {
    if (held.current && !exactSelection(held.current)) disarm()
  }

  function inside(button: HTMLButtonElement) {
    return (
      root.current?.isConnected === true &&
      root.current.ownerDocument === window.document &&
      visible(button) &&
      root.current.contains(button)
    )
  }

  function choose(button: HTMLButtonElement) {
    if (held.current || !handoff || !projectId || !source) return
    const ticket = authority.capture()
    const element = draftRef.current
    if (
      !ticket ||
      !element ||
      !sourceLive(source) ||
      chooser.current !== button ||
      !inside(button)
    ) {
      setUnavailable(true)
      return
    }
    const selection = selectedReplacementText(
      source.draft,
      element.value,
      element.selectionStart,
      element.selectionEnd,
    )
    if (!selection) {
      setUnavailable(true)
      return
    }
    const prefix = ordinal + '. '
    const name = prefix + source.name.slice(0, 256 - prefix.length).toWellFormed()
    const item: Armed<T> = {
      epoch: ++epoch.current,
      file: source,
      element,
      ticket,
      selection,
      unbind: null,
    }
    retireForward()
    if (!current(item) || !exactSelection(item)) {
      setUnavailable(true)
      return
    }
    const permits = () => held.current === item && current(item) && exactSelection(item)
    held.current = item
    item.unbind = handoff.replacement.bind(projectId, client, (replacement) => {
      if (!permits()) return null
      const proposal = proposeReplacement(item.file.draft, element.value, selection, replacement)
      if (proposal.kind !== 'ready') return null
      return {
        name,
        oldText: item.selection.text,
        permits,
        apply(permit: () => boolean) {
          if (!permits() || !permit() || !permits()) return false
          const consumed = takeTarget()
          undoHeld.current = null
          let inverse: Undo<T> | null = null
          try {
            const changed = replace(item.file, proposal.draft)
            if (!changed) return false
            inverse = {
              epoch: ++epoch.current,
              file: changed,
              previous: item.file.draft,
              element,
              ticket,
            }
            return true
          } finally {
            finish(consumed, inverse)
          }
        },
      }
    })
    if (!permits()) {
      // A synchronous binding invalidation may already have retired this target.
      item.unbind?.()
      if (held.current === item) disarm()
      return
    }
    setArmed(item)
    setUnavailable(false)
  }

  function restore(inverse: Undo<T>, button: HTMLButtonElement) {
    if (
      undoHeld.current !== inverse ||
      source !== inverse.file ||
      undoButton.current !== button ||
      !inside(button) ||
      !current(inverse)
    )
      return
    const consumed = takeTarget()
    undoHeld.current = null
    try {
      replace(inverse.file, inverse.previous)
    } finally {
      finish(consumed, null)
    }
  }

  function finish(consumed: Armed<T> | null, inverse: Undo<T> | null) {
    // Publish the local Undo first, so a reentrant scope change during notification
    // can retire it rather than resurrecting permission for an old editor.
    undoHeld.current = inverse
    setUndo(inverse)
    setArmed(null)
    setUnavailable(false)
    try {
      consumed?.unbind?.()
    } finally {
      handoff?.invalidate()
    }
  }

  return {
    disarm,
    retire,
    selectionChanged,
    controls:
      handoff && projectId && source ? (
        <>
          {armed?.file === source ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className={wrap}
              key={'cancel:' + armed.epoch}
              onClick={() => held.current === armed && disarm()}
            >
              {t('panel.localFile.replacement.cancel')}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className={wrap}
              key={'choose:' + source.id}
              ref={chooser}
              onClick={(event) => choose(event.currentTarget)}
            >
              {t('panel.localFile.replacement.choose')}
            </Button>
          )}
          {undo?.file === source && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className={wrap}
              key={'undo:' + undo.epoch}
              ref={undoButton}
              onClick={(event) => restore(undo, event.currentTarget)}
            >
              {t('panel.localFile.replacement.undo')}
            </Button>
          )}
        </>
      ) : null,
    feedback:
      handoff && source ? (
        <>
          {armed?.file === source && <p role="status">{t('panel.localFile.replacement.armed')}</p>}
          {undo?.file === source && <p role="status">{t('panel.localFile.replacement.applied')}</p>}
          {unavailable && <p role="status">{t('panel.localFile.replacement.unavailable')}</p>}
        </>
      ) : null,
  }
}
