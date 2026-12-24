import { agentSessionsTopic } from '@braskit/contracts'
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
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { selectedReplacementText } from '../../review-handoff/replacement-model.ts'
import type { HandoffTicket, TextSelection } from '../../review-handoff/model.ts'
import type { ReplacementOffer } from '../../review-handoff/replacement-broker.ts'
import { textareaDisplayValue } from '../../review-handoff/selection-text.ts'
import { useHandoffScope } from '../../review-handoff/scope.ts'
import {
  latestReplacementReply,
  type ReplyProof,
  type createReplyProof,
} from './reply-replacement-proof.ts'

type Candidate = {
  element: HTMLTextAreaElement
  selection: TextSelection
  ticket: HandoffTicket
  revision: object
}
type Held = Candidate & { offer: ReplacementOffer }
const CONTROL = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'

function visible(element: HTMLElement): boolean {
  if (
    !element.isConnected ||
    element.ownerDocument !== window.document ||
    element.closest('[hidden]')
  )
    return false
  if (typeof element.checkVisibility === 'function')
    return element.checkVisibility({ visibilityProperty: true })
  // In a DOM without layout, inspect ancestor visibility rather than treating a zero box as hidden.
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

export function ReplyReplacement({
  proof,
  snapshot,
  location,
  selected,
}: {
  proof: ReturnType<typeof createReplyProof>
  snapshot: ReplyProof
  location: PanelWindowLocation | undefined
  selected(): boolean
}) {
  const { t } = useTranslation()
  const root = useRef<HTMLDivElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const confirmation = useRef<HTMLButtonElement>(null)
  const { handoff, authority, projectId, client } = useHandoffScope(location, root)
  const sessionStore = client.collection(agentSessionsTopic)
  const sessions = useStore(sessionStore)
  const session =
    sessions.status === 'ready' && sessions.ids.includes(snapshot.sessionId)
      ? sessions.byId[snapshot.sessionId]
      : undefined
  const reply =
    session && session.projectId === projectId
      ? latestReplacementReply(snapshot.rows, session)
      : null
  const [open, setOpen] = useState(false)
  const openHeld = useRef(false)
  const revision = useRef<object>({})
  const held = useRef<Held | null>(null)
  const confirming = useRef(false)
  const [preview, setPreview] = useState<Held | null>(null)
  const [feedback, setFeedback] = useState<'unavailable' | 'applied' | 'uncertain' | null>(null)

  const cancel = useCallback(() => {
    revision.current = {}
    const old = held.current
    held.current = null
    old?.offer.cancel()
    setPreview(null)
  }, [])
  const retire = useCallback(() => {
    const wasOpen = held.current !== null
    cancel()
    openHeld.current = false
    setOpen(false)
    setFeedback(wasOpen ? 'unavailable' : null)
  }, [cancel])
  useLayoutEffect(() => {
    retire()
    const stops = [
      proof.subscribe(retire),
      sessionStore.subscribe(retire),
      authority.subscribe(retire),
      handoff?.replacement.subscribe(() => {
        if (held.current && !confirming.current) {
          cancel()
          setFeedback('unavailable')
        }
      }),
    ]
    return () => {
      const old = held.current
      held.current = null
      openHeld.current = false
      revision.current = {}
      old?.offer.cancel()
      for (const stop of stops) stop?.()
    }
  }, [proof, snapshot, sessionStore, session, handoff, authority, cancel, retire])

  function current() {
    const latest = sessionStore.getState()
    return (
      handoff?.replacement.matches(projectId, client) === true &&
      !!session &&
      !!reply &&
      proof.get() === snapshot &&
      snapshot.connection === client.connection.getState() &&
      selected() &&
      latest.status === 'ready' &&
      latest.ids.includes(session.id) &&
      latest.byId[session.id] === session &&
      latestReplacementReply(snapshot.rows, session) === reply &&
      !!root.current &&
      visible(root.current)
    )
  }
  function permits(item: Candidate) {
    return (
      current() &&
      revision.current === item.revision &&
      authority.permits(item.ticket) &&
      textarea.current === item.element &&
      visible(item.element) &&
      item.element.selectionStart === item.selection.start &&
      item.element.selectionEnd === item.selection.end &&
      selectedReplacementText(
        reply!.text,
        item.element.value,
        item.selection.start,
        item.selection.end,
      )?.text === item.selection.text
    )
  }

  function prepare(button: HTMLButtonElement) {
    if (
      !openHeld.current ||
      !open ||
      button !== trigger.current ||
      !visible(button) ||
      !reply ||
      held.current ||
      !current()
    )
      return
    const element = textarea.current
    const ticket = authority.capture()
    if (!element || !ticket) return
    const selection = selectedReplacementText(
      reply.text,
      element.value,
      element.selectionStart,
      element.selectionEnd,
    )
    if (!selection) {
      setFeedback('unavailable')
      return
    }
    const candidate = { element, selection, ticket, revision: revision.current }
    const offer = handoff?.replacement.offer(projectId, client, selection.text, () =>
      permits(candidate),
    )
    if (!offer || !permits(candidate)) {
      offer?.cancel()
      setFeedback('unavailable')
      return
    }
    const item: Held = { ...candidate, offer }
    held.current = item
    setFeedback(null)
    setPreview(item)
  }
  function confirm(item: Held, button: HTMLButtonElement) {
    if (
      held.current !== item ||
      button !== confirmation.current ||
      !visible(button) ||
      !permits(item)
    ) {
      cancel()
      setFeedback('unavailable')
      return
    }
    confirming.current = true
    let applied = false
    try {
      applied = item.offer.confirm()
    } finally {
      confirming.current = false
    }
    cancel()
    setFeedback(applied ? 'applied' : 'uncertain')
  }

  useLayoutEffect(() => {
    const element = textarea.current
    if (open && element && visible(element)) element.focus()
  }, [open])

  if (!handoff || !reply) return null
  const labels = 'panel.agent.replacement' as const
  return (
    <div ref={root} className="flex min-w-0 flex-col gap-2">
      <div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className={CONTROL}
          onClick={() => {
            if (!current()) return
            cancel()
            setFeedback(null)
            openHeld.current = !openHeld.current
            setOpen(openHeld.current)
          }}
        >
          {t(open ? `${labels}.close` : `${labels}.select`)}
        </Button>
      </div>
      {open && (
        <div className="flex min-w-0 flex-col gap-2">
          <textarea
            ref={textarea}
            aria-label={t(`${labels}.selection`)}
            className="min-h-20 w-full rounded-(--bk-radius) border border-border bg-bg p-2 text-fg"
            readOnly
            value={textareaDisplayValue(reply.text)}
            onPointerDown={cancel}
            onSelect={() => {
              const item = held.current
              if (
                item &&
                (item.element.selectionStart !== item.selection.start ||
                  item.element.selectionEnd !== item.selection.end)
              )
                cancel()
            }}
            onKeyDown={(event) => {
              if (
                event.key.startsWith('Arrow') ||
                ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key) ||
                ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
              )
                cancel()
            }}
          />
          <div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className={CONTROL}
              ref={trigger}
              onClick={(event) => prepare(event.currentTarget)}
            >
              {t(`${labels}.preview`)}
            </Button>
          </div>
        </div>
      )}
      {feedback && <p role="status">{t(`${labels}.${feedback}`)}</p>}
      <AlertDialog
        open={preview !== null}
        onOpenChange={(value) => {
          if (!value) cancel()
        }}
      >
        {preview && (
          <AlertDialogContent
            className="max-w-2xl wrap-anywhere"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const button = trigger.current
              if (button && visible(button) && current()) button.focus()
            }}
          >
            <AlertDialogTitle>{t(`${labels}.title`)}</AlertDialogTitle>
            <AlertDialogDescription>{t(`${labels}.disclosure`)}</AlertDialogDescription>
            <p className="wrap-anywhere" dir="auto">
              {t(`${labels}.target`, { name: preview.offer.preview.name })}
            </p>
            {(['old', 'next'] as const).map((kind) => {
              const text =
                kind === 'old' ? preview.offer.preview.oldText : preview.offer.preview.newText
              return (
                <div key={kind} className="min-w-0">
                  <pre
                    role="region"
                    aria-label={t(`${labels}.${kind}`, { count: text.length })}
                    tabIndex={0}
                    className="max-h-40 overflow-auto wrap-anywhere whitespace-pre-wrap rounded-(--bk-radius) border border-border p-2 font-mono text-sm"
                  >
                    {text}
                  </pre>
                  <details className="mt-1 text-xs text-muted">
                    <summary>{t(`${labels}.escaped`)}</summary>
                    <pre className="max-h-32 overflow-auto wrap-anywhere whitespace-pre-wrap font-mono">
                      {JSON.stringify(text)}
                    </pre>
                  </details>
                </div>
              )
            })}
            <div className="flex flex-wrap justify-end gap-2">
              <AlertDialogCancel asChild>
                <Button type="button" variant="secondary" className={CONTROL}>
                  {t('common.cancel')}
                </Button>
              </AlertDialogCancel>
              <AlertDialogAction asChild>
                <Button
                  type="button"
                  className={CONTROL}
                  ref={confirmation}
                  onClick={(event) => confirm(preview, event.currentTarget)}
                >
                  {t(`${labels}.apply`)}
                </Button>
              </AlertDialogAction>
            </div>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </div>
  )
}
