import {
  DRAFT_CODING_MAX_INSTRUCTION_UNITS,
  DraftCodingInstruction,
  DraftCodingStartInput,
  DraftCodingText,
  advanceDraftCoding,
  cancelDraftCoding,
  getDraftCodingAvailability,
  startDraftCoding,
} from '@braskit/contracts'
import type { ClientSession, ConnectionState } from '@braskit/client-core'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { HandoffTicket } from '../../review-handoff/model.ts'
import {
  createLocalReplacementBroker,
  type ReplacementOffer,
} from '../../review-handoff/replacement-broker.ts'
import { useHandoffScope } from '../../review-handoff/scope.ts'
import type { PrivateReplacementTarget } from './useReplacementTarget.tsx'

type OpenConnection = Extract<ConnectionState, { status: 'open' }>
type Phase =
  | 'checking'
  | 'ready'
  | 'notConfigured'
  | 'starting'
  | 'awaiting'
  | 'advancing'
  | 'proposal'
type Notice = 'unavailable' | 'uncertain' | 'cancelled' | 'applied'
type Card = {
  projectId: string
  client: ClientSession
  connection: OpenConnection
  ticket: HandoffTicket
  target: PrivateReplacementTarget
  broker: ReturnType<typeof createLocalReplacementBroker>
  phase: Phase
  instruction: string
  acknowledged: boolean
  runId: string | null
  offer: ReplacementOffer | null
}
const sequences = new WeakMap<OpenConnection, number>()
const wrap = 'h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere'

function writable(connection: ConnectionState): connection is OpenConnection {
  return (
    connection.status === 'open' &&
    connection.session.scopes.includes('read') &&
    connection.session.scopes.includes('write')
  )
}

function release(card: Card | null) {
  if (!card) return
  card.target.retire()
  card.broker.retire()
  if (
    card.runId &&
    card.phase !== 'proposal' &&
    card.client.connection.getState() === card.connection &&
    writable(card.connection)
  ) {
    // Never retry, reconnect, switch credentials, or ask another client to cancel.
    try {
      void card.client.rpc.call(cancelDraftCoding, { runId: card.runId }).catch(() => {})
    } catch {
      // Cancellation is best effort; local authority has already been retired.
    }
  }
}

/** A private, local two-step grant. No other panel receives the run or its selected text. */
export function useDraftCoding(props: {
  available: boolean
  root: RefObject<HTMLElement | null>
  draftRef: RefObject<HTMLTextAreaElement | null>
  location: PanelWindowLocation | undefined
  createTarget(button: HTMLButtonElement): PrivateReplacementTarget | null
}) {
  const { t } = useTranslation()
  const { handoff, authority, client, projectId } = useHandoffScope(props.location, props.draftRef)
  const held = useRef<Card | null>(null)
  const [card, setCard] = useState<Card | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const instruction = useRef<HTMLTextAreaElement>(null)
  const acknowledgement = useRef<HTMLInputElement>(null)
  const openButton = useRef<HTMLButtonElement>(null)
  const runButton = useRef<HTMLButtonElement>(null)
  const continueButton = useRef<HTMLButtonElement>(null)
  const applyButton = useRef<HTMLButtonElement>(null)

  const stop = useCallback((feedback?: Notice) => {
    const previous = held.current
    held.current = null
    setCard(null)
    setNotice(feedback ?? (previous?.runId && previous.phase !== 'proposal' ? 'cancelled' : null))
    release(previous)
  }, [])
  const retire = useCallback(() => stop(), [stop])

  useLayoutEffect(() => {
    retire()
    const offAuthority = authority.subscribe(retire)
    const offBroker = handoff?.subscribe(() => {
      if (!handoff.matches(projectId, client)) retire()
    })
    return () => {
      offAuthority()
      offBroker?.()
      const previous = held.current
      held.current = null
      release(previous)
    }
  }, [authority, handoff, projectId, client, retire])

  function inside(control: HTMLElement | null): boolean {
    return (
      !!control?.isConnected &&
      control.ownerDocument === window.document &&
      props.root.current?.isConnected === true &&
      props.root.current.ownerDocument === window.document &&
      props.root.current.contains(control)
    )
  }

  function current(item: Card): boolean {
    return (
      held.current === item &&
      item.client === client &&
      item.projectId === projectId &&
      client.connection.getState() === item.connection &&
      writable(item.connection) &&
      authority.permits(item.ticket) &&
      handoff?.matches(projectId, client) === true &&
      item.broker.matches(projectId, client) &&
      item.target.permits()
    )
  }

  function approved(item: Card): boolean {
    return (
      item.acknowledged &&
      inside(instruction.current) &&
      inside(acknowledgement.current) &&
      instruction.current?.value === item.instruction &&
      acknowledgement.current?.checked === true &&
      DraftCodingInstruction.safeParse(item.instruction).success &&
      DraftCodingText.safeParse(item.target.selection.text).success
    )
  }

  function publish(item: Card) {
    held.current = item
    setCard(item)
  }

  function stillCurrent(item: Card): boolean {
    if (current(item)) return true
    if (held.current === item) retire()
    return false
  }

  async function open(button: HTMLButtonElement) {
    if (
      held.current ||
      !handoff ||
      !projectId ||
      !props.available ||
      openButton.current !== button ||
      !inside(button)
    )
      return
    const connection = client.connection.getState()
    const ticket = authority.capture()
    if (!ticket || !writable(connection)) {
      setNotice('unavailable')
      return
    }
    const target = props.createTarget(button)
    if (!target || !DraftCodingText.safeParse(target.selection.text).success) {
      target?.retire()
      setNotice('unavailable')
      return
    }
    const broker = createLocalReplacementBroker(projectId, client)
    broker.bind(projectId, client, target.prepare)
    const item: Card = {
      client,
      connection,
      projectId,
      ticket,
      target,
      broker,
      phase: 'checking',
      instruction: '',
      acknowledged: false,
      runId: null,
      offer: null,
    }
    publish(item)
    setNotice(null)
    if (!stillCurrent(item)) return
    try {
      const response = await client.rpc.call(getDraftCodingAvailability, {})
      if (!stillCurrent(item)) return
      const result = getDraftCodingAvailability.result.safeParse(response)
      if (!result.success) {
        stop('unavailable')
        return
      }
      publish({ ...item, phase: result.data.configured ? 'ready' : 'notConfigured' })
    } catch {
      if (stillCurrent(item)) stop('unavailable')
    }
  }

  async function run(item: Card, button: HTMLButtonElement) {
    if (
      item.phase !== 'ready' ||
      runButton.current !== button ||
      !inside(button) ||
      !stillCurrent(item) ||
      !approved(item)
    )
      return
    const sequence = (sequences.get(item.connection) ?? 0) + 1
    const input = DraftCodingStartInput.safeParse({
      projectId: item.projectId,
      runId: crypto.randomUUID(),
      sequence,
      acknowledged: true,
      instruction: item.instruction,
      approvedText: item.target.selection.text,
    })
    if (!input.success) {
      stop('unavailable')
      return
    }
    sequences.set(item.connection, sequence)
    const pending: Card = { ...item, phase: 'starting', runId: input.data.runId }
    publish(pending)
    if (!stillCurrent(pending) || !approved(pending)) {
      if (held.current === pending) stop('uncertain')
      return
    }
    try {
      const response = await client.rpc.call(startDraftCoding, input.data)
      if (!stillCurrent(pending)) return
      const result = startDraftCoding.result.safeParse(response)
      if (!result.success || result.data.runId !== pending.runId) {
        stop('uncertain')
        return
      }
      publish({ ...pending, phase: 'awaiting' })
    } catch {
      if (stillCurrent(pending)) stop('uncertain')
    }
  }

  async function advance(item: Card, button: HTMLButtonElement) {
    if (
      item.phase !== 'awaiting' ||
      !item.runId ||
      continueButton.current !== button ||
      !inside(button) ||
      !stillCurrent(item)
    )
      return
    if (!approved(item)) {
      stop('uncertain')
      return
    }
    const pending: Card = { ...item, phase: 'advancing' }
    publish(pending)
    if (!stillCurrent(pending) || !approved(pending)) {
      if (held.current === pending) stop('uncertain')
      return
    }
    try {
      const response = await client.rpc.call(advanceDraftCoding, { runId: item.runId })
      if (!stillCurrent(pending)) return
      const result = advanceDraftCoding.result.safeParse(response)
      if (
        !result.success ||
        result.data.runId !== pending.runId ||
        result.data.oldText !== pending.target.selection.text ||
        !approved(pending)
      ) {
        stop('uncertain')
        return
      }
      // Ordinary Review cannot reach this private preview.
      const proposal: Card = { ...pending, phase: 'proposal', offer: null }
      held.current = proposal
      const offer = proposal.broker.offer(
        projectId,
        client,
        result.data.newText,
        () => current(proposal) && approved(proposal),
      )
      if (!offer || !current(proposal)) {
        if (held.current === proposal) stop('uncertain')
        return
      }
      proposal.offer = offer
      setCard(proposal)
    } catch {
      if (held.current === pending || held.current?.runId === pending.runId) stop('uncertain')
    }
  }

  function apply(item: Card, button: HTMLButtonElement) {
    if (
      item.phase !== 'proposal' ||
      !item.offer ||
      applyButton.current !== button ||
      !inside(button) ||
      !stillCurrent(item)
    )
      return
    if (!approved(item)) {
      stop('uncertain')
      return
    }
    let okay = false
    try {
      okay = item.offer.confirm()
    } finally {
      stop(okay ? 'applied' : 'uncertain')
    }
  }

  const labels = 'panel.localFile.coding' as const
  return {
    retire,
    selectionChanged() {
      const item = held.current
      if (item && !current(item)) retire()
    },
    controls:
      props.available && handoff && projectId && !card ? (
        <Button
          ref={openButton}
          type="button"
          size="sm"
          variant="secondary"
          className={wrap}
          onClick={(event) => void open(event.currentTarget)}
        >
          {t(`${labels}.open`)}
        </Button>
      ) : null,
    content: (
      <>
        {notice && <p role="status">{t(`${labels}.${notice}`)}</p>}
        {card && (
          <section
            aria-label={t(`${labels}.group`)}
            className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border p-3"
          >
            <h2 className="font-semibold">{t(`${labels}.group`)}</h2>
            <p className="text-muted">{t(`${labels}.disclosure`)}</p>
            <pre
              role="region"
              tabIndex={0}
              aria-label={t(`${labels}.selected`)}
              className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-(--bk-radius) border border-border p-2 font-mono text-sm"
            >
              {card.target.selection.text}
            </pre>
            <details>
              <summary>{t(`${labels}.escaped`)}</summary>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere font-mono text-sm">
                {JSON.stringify(card.target.selection.text)}
              </pre>
            </details>
            <p role="status">{t(`${labels}.${card.phase}`)}</p>
            {card.phase !== 'checking' && card.phase !== 'notConfigured' && (
              <>
                <label className="grid min-w-0 gap-1">
                  {t(`${labels}.instruction`)}
                  <textarea
                    ref={instruction}
                    spellCheck={false}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    className="min-w-0 resize-y rounded-(--bk-radius) border border-border p-2"
                    value={card.instruction}
                    disabled={card.phase !== 'ready'}
                    maxLength={DRAFT_CODING_MAX_INSTRUCTION_UNITS}
                    onChange={(event) => {
                      if (current(card) && card.phase === 'ready')
                        publish({
                          ...card,
                          instruction: event.currentTarget.value,
                          acknowledged: false,
                        })
                    }}
                  />
                </label>
                <label className="flex items-start gap-2">
                  <input
                    ref={acknowledgement}
                    type="checkbox"
                    checked={card.acknowledged}
                    disabled={card.phase !== 'ready'}
                    onChange={(event) => {
                      if (current(card) && card.phase === 'ready')
                        publish({ ...card, acknowledged: event.currentTarget.checked })
                    }}
                  />
                  <span>{t(`${labels}.consent`)}</span>
                </label>
              </>
            )}
            {card.phase === 'proposal' && card.offer && (
              <>
                <p className="wrap-anywhere">
                  {t(`${labels}.target`, { name: card.offer.preview.name })}
                </p>
                {(['old', 'next'] as const).map((kind) => {
                  const text =
                    kind === 'old' ? card.offer!.preview.oldText : card.offer!.preview.newText
                  return (
                    <div key={kind} className="min-w-0">
                      <pre
                        role="region"
                        tabIndex={0}
                        aria-label={t(`${labels}.${kind}`)}
                        className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-(--bk-radius) border border-border p-2 font-mono text-sm"
                      >
                        {text}
                      </pre>
                      <details>
                        <summary>{t(`${labels}.escaped`)}</summary>
                        <pre className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere font-mono text-sm">
                          {JSON.stringify(text)}
                        </pre>
                      </details>
                    </div>
                  )
                })}
              </>
            )}
            <div className="flex flex-wrap gap-2">
              {card.phase === 'ready' && (
                <Button
                  ref={runButton}
                  type="button"
                  className={wrap}
                  disabled={
                    !card.acknowledged ||
                    !DraftCodingInstruction.safeParse(card.instruction).success
                  }
                  onClick={(event) => void run(card, event.currentTarget)}
                >
                  {t(`${labels}.run`)}
                </Button>
              )}
              {card.phase === 'awaiting' && (
                <Button
                  ref={continueButton}
                  type="button"
                  className={wrap}
                  onClick={(event) => void advance(card, event.currentTarget)}
                >
                  {t(`${labels}.advance`)}
                </Button>
              )}
              {card.phase === 'proposal' && (
                <Button
                  ref={applyButton}
                  type="button"
                  className={wrap}
                  onClick={(event) => apply(card, event.currentTarget)}
                >
                  {t(`${labels}.apply`)}
                </Button>
              )}
              <Button
                variant="secondary"
                type="button"
                className={wrap}
                onClick={() => held.current === card && retire()}
              >
                {t(card.runId ? `${labels}.cancel` : `${labels}.close`)}
              </Button>
            </div>
          </section>
        )}
      </>
    ),
  }
}
