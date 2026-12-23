import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Button,
} from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import {
  selectedReviewText,
  type HandoffOffer,
  type HandoffTicket,
  type TextSelection,
} from './model.ts'
import { useHandoffScope } from './scope.ts'

type Source = { draft: string }
type Preview = {
  source: Source
  element: HTMLTextAreaElement
  ticket: HandoffTicket
  selection: TextSelection
  offer: HandoffOffer
}

function sameSelection(element: HTMLTextAreaElement, selection: TextSelection) {
  return element.selectionStart === selection.start && element.selectionEnd === selection.end
}

/** A preview belongs to one explicit local source and is never queued for another mount. */
export function useReviewHandoffPreview({
  location,
  draftRef,
  source,
  sourceLive,
  origin,
}: {
  location: PanelWindowLocation | undefined
  draftRef: RefObject<HTMLTextAreaElement | null>
  source: Source | null
  sourceLive(): boolean
  origin: 'localFile' | 'worktrees'
}) {
  const { t } = useTranslation()
  const { handoff, authority, projectId, client } = useHandoffScope(location, draftRef)
  const held = useRef<Preview | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [feedback, setFeedback] = useState<'select' | 'unavailable' | 'copied' | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const confirmation = useRef<HTMLButtonElement>(null)
  const dismiss = useCallback(() => {
    held.current = null
    setPreview(null)
  }, [])
  const retire = useCallback(() => {
    dismiss()
    setFeedback(null)
  }, [dismiss])
  useLayoutEffect(() => {
    retire()
    const offSource = authority.subscribe(retire)
    const offTarget = handoff?.subscribe(() => {
      // A successful copy invalidates the target binding too; do not erase its confirmation.
      if (held.current) {
        dismiss()
        setFeedback('unavailable')
      }
    })
    return () => {
      held.current = null
      offSource()
      offTarget?.()
    }
  }, [authority, handoff, source, retire, dismiss])

  function selectionChanged() {
    const item = held.current
    if (item && !sameSelection(item.element, item.selection)) retire()
  }

  function prepare(button: HTMLButtonElement) {
    if (held.current) return
    const element = draftRef.current
    const ticket = authority.capture()
    if (
      !ticket ||
      !source ||
      !sourceLive() ||
      !element ||
      !button.isConnected ||
      button !== trigger.current ||
      button.ownerDocument !== window.document
    ) {
      setFeedback('unavailable')
      return
    }
    const selection = selectedReviewText(
      source.draft,
      element.value,
      element.selectionStart,
      element.selectionEnd,
    )
    if (!selection) {
      setFeedback('select')
      return
    }
    const offer = handoff?.offer(projectId, client)
    if (!offer) {
      setFeedback('unavailable')
      return
    }
    const item = { source, element, ticket, selection, offer }
    held.current = item
    setFeedback(null)
    setPreview(item)
  }

  function confirm(item: Preview, button: HTMLButtonElement) {
    if (held.current !== item) return
    dismiss()
    const copied = item.offer.confirm(
      item.selection.text,
      () =>
        button.isConnected &&
        button.ownerDocument === window.document &&
        confirmation.current === button &&
        source === item.source &&
        sourceLive() &&
        draftRef.current === item.element &&
        authority.permits(item.ticket) &&
        sameSelection(item.element, item.selection) &&
        selectedReviewText(
          item.source.draft,
          item.element.value,
          item.selection.start,
          item.selection.end,
        )?.text === item.selection.text,
    )
    setFeedback(copied ? 'copied' : 'unavailable')
  }

  return {
    retire,
    selectionChanged,
    action: (
      <Button
        type="button"
        size="sm"
        variant="secondary"
        ref={trigger}
        className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
        onClick={(event) => prepare(event.currentTarget)}
      >
        {t(`panel.${origin}.handoff.prepare`)}
      </Button>
    ),
    details: (
      <>
        {feedback && <p role="status">{t(`panel.${origin}.handoff.${feedback}`)}</p>}
        <AlertDialog
          open={preview !== null}
          onOpenChange={(open) => {
            if (!open) dismiss()
          }}
        >
          {preview && (
            <AlertDialogContent
              className="max-w-2xl wrap-anywhere"
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                const button = trigger.current
                if (button?.isConnected && button.ownerDocument === window.document) button.focus()
              }}
            >
              <AlertDialogTitle>{t(`panel.${origin}.handoff.title`)}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(`panel.${origin}.handoff.description`, { count: preview.selection.text.length })}
              </AlertDialogDescription>
              <pre
                role="region"
                aria-label={t(`panel.${origin}.handoff.preview`)}
                tabIndex={0}
                className="max-h-52 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-(--bk-radius) border border-border p-2 font-mono text-sm"
              >
                {preview.selection.text}
              </pre>
              <div className="flex flex-wrap justify-end gap-2">
                <AlertDialogCancel asChild>
                  <Button type="button" variant="secondary">
                    {t('common.cancel')}
                  </Button>
                </AlertDialogCancel>
                <AlertDialogAction asChild>
                  <Button
                    type="button"
                    ref={confirmation}
                    onClick={(event) => confirm(preview, event.currentTarget)}
                  >
                    {t(`panel.${origin}.handoff.confirm`)}
                  </Button>
                </AlertDialogAction>
              </div>
            </AlertDialogContent>
          )}
        </AlertDialog>
      </>
    ),
  }
}
