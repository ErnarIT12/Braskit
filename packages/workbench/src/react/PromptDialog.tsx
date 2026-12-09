import { Button, Dialog, DialogContent, DialogTitle, Input } from '@braskit/ui'
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

/** The focused element of the window that has focus, or null when there is none. */
function focusedElement(documents: readonly Document[]): HTMLElement | null {
  // A popout is another document, so `document.activeElement` alone would miss it.
  const focused = documents.find((candidate) => candidate !== document && candidate.hasFocus())
  const element = (focused ?? document).activeElement
  return element !== null && 'focus' in element && typeof element.focus === 'function'
    ? (element as HTMLElement)
    : null
}

/**
 * Dialogs render in the main window, whichever window asked for them. Radix returns focus only
 * to a trigger, and these dialogs have none, so they remember the element that had focus when
 * they opened and put focus back there when they close.
 */
export function useFocusReturn(documents: readonly Document[]): () => void {
  const [target] = useState(() => focusedElement(documents))
  useEffect(() => {
    // The dialog is in the main window; make sure keys go there while it is open.
    if (target && target.ownerDocument !== document) window.focus()
  }, [target])
  return useCallback(() => {
    if (!target?.isConnected) return
    if (target.ownerDocument !== document) target.ownerDocument.defaultView?.focus()
    target.focus()
  }, [target])
}

export type PromptDialogProps = {
  title: string
  label: string
  maxLength: number
  documents: readonly Document[]
  onSubmit(value: string): void
  onClose(): void
}

/** Asks for one line of text. Mount it to open it, unmount it to close it. */
export function PromptDialog(props: PromptDialogProps): ReactElement {
  const { t } = useTranslation()
  const [value, setValue] = useState('')
  const restoreFocus = useFocusReturn(props.documents)
  const trimmed = value.trim()
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent
        aria-describedby={undefined}
        data-testid="prompt-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          restoreFocus()
        }}
      >
        <DialogTitle>{props.title}</DialogTitle>
        <form
          className="grid gap-(--bk-space-3)"
          onSubmit={(event) => {
            event.preventDefault()
            if (!trimmed) return
            props.onSubmit(trimmed)
            props.onClose()
          }}
        >
          <label className="grid gap-(--bk-space-1) text-sm">
            <span>{props.label}</span>
            <Input
              value={value}
              maxLength={props.maxLength}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="flex justify-end gap-(--bk-space-2)">
            <Button variant="ghost" onClick={props.onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!trimmed}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
