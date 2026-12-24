import {
  DraftCodingText,
  advanceParallelDraftCoding,
  getParallelDraftCodingAvailability,
  startParallelDraftCoding,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { createLocalReplacementBroker } from '../../review-handoff/replacement-broker.ts'
import { useHandoffScope } from '../../review-handoff/scope.ts'
import { measuredCodingStage } from './DraftCodingUsage.tsx'
import {
  insideCodingPanel,
  nextCodingSequence,
  reserveCodingRunId,
  writableCodingConnection,
  type CodingPanelProps,
} from './draft-coding-common.ts'
import {
  canChoose,
  initialWorker,
  pendingWorker,
  replaceWorker,
  slots,
  useWorkerRefs,
  validTasks,
  type Card,
  type Grant,
  type Notice,
  type Slot,
  type Worker,
} from './parallel-draft-coding-model.ts'
import { ParallelDraftCodingCard } from './ParallelDraftCodingCard.tsx'
import { releasePair, sendCancel } from './parallel-draft-coding-lifecycle.ts'

const labels = 'panel.localFile.parallel' as const
const unavailable = { kind: 'unavailable' } as const

/** One frozen local selection, two independent approved tasks, one possible local mutation. */
export function useParallelDraftCoding(props: CodingPanelProps) {
  const { t } = useTranslation()
  const { handoff, authority, client, projectId } = useHandoffScope(props.location, props.draftRef)
  const held = useRef<Card | null>(null)
  const [card, setCard] = useState<Card | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const refs = { a: useWorkerRefs(), b: useWorkerRefs() }
  const openRef = useRef<HTMLButtonElement>(null)
  const startRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const applyRef = useRef<HTMLButtonElement>(null)

  const stop = useCallback((feedback?: Notice) => {
    const previous = held.current
    held.current = null
    setCard(null)
    setNotice(
      feedback ??
        (previous?.groupId && slots.some((slot) => pendingWorker(previous.workers[slot]))
          ? 'cancelled'
          : null),
    )
    releasePair(previous)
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
      releasePair(previous)
    }
  }, [authority, client, projectId, handoff, retire])

  function inside(control: HTMLElement | null) {
    return insideCodingPanel(props.root, control)
  }
  function permits(grant: Grant) {
    return (
      held.current?.grant === grant &&
      grant.client === client &&
      grant.projectId === projectId &&
      client.connection.getState() === grant.connection &&
      writableCodingConnection(grant.connection) &&
      authority.permits(grant.ticket) &&
      handoff?.matches(projectId, client) === true &&
      grant.broker.matches(projectId, client) &&
      grant.target.permits()
    )
  }
  function live(grant: Grant): Card | null {
    const item = held.current
    if (item?.grant !== grant) return null
    if (permits(grant)) return item
    retire()
    return null
  }
  function liveWorker(grant: Grant, slot: Slot, expected: Worker): Card | null {
    const item = live(grant)
    return item?.phase === 'running' && item.workers[slot] === expected ? item : null
  }
  function approved(item: Card) {
    return (
      validTasks(item) &&
      DraftCodingText.safeParse(item.grant.target.selection.text).success &&
      slots.every((slot) => {
        const controls = refs[slot]
        return (
          inside(controls.instruction.current) &&
          inside(controls.consent.current) &&
          controls.instruction.current?.value === item.workers[slot].instruction &&
          controls.consent.current?.checked === true
        )
      })
    )
  }
  function publish(item: Card) {
    held.current = item
    setCard(item)
  }

  async function open(button: HTMLButtonElement) {
    if (
      held.current ||
      !projectId ||
      !handoff ||
      !props.available ||
      openRef.current !== button ||
      !inside(button)
    )
      return
    const connection = client.connection.getState()
    const ticket = authority.capture()
    if (!ticket || ticket.connection !== connection || !writableCodingConnection(connection)) {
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
    const grant: Grant = { client, connection, ticket, projectId, target, broker }
    const item: Card = {
      grant,
      phase: 'checking',
      groupId: null,
      workers: { a: initialWorker(), b: initialWorker() },
      chosen: null,
      offer: null,
    }
    publish(item)
    setNotice(null)
    if (live(grant) !== item) return
    try {
      const response = await client.rpc.call(getParallelDraftCodingAvailability, {})
      if (live(grant) !== item) return
      const result = getParallelDraftCodingAvailability.result.safeParse(response)
      if (!result.success) stop('unavailable')
      else publish({ ...item, phase: result.data.configured ? 'ready' : 'notConfigured' })
    } catch {
      if (live(grant) === item) stop('unavailable')
    }
  }

  function changeInstruction(item: Card, slot: Slot, control: HTMLTextAreaElement) {
    const latest = live(item.grant)
    if (
      latest?.phase !== 'ready' ||
      latest.workers[slot] !== item.workers[slot] ||
      refs[slot].instruction.current !== control ||
      !inside(control)
    )
      return
    publish(
      replaceWorker(latest, slot, {
        ...latest.workers[slot],
        instruction: control.value,
        acknowledged: false,
      }),
    )
  }
  function changeConsent(item: Card, slot: Slot, control: HTMLInputElement) {
    const latest = live(item.grant)
    if (
      latest?.phase !== 'ready' ||
      latest.workers[slot] !== item.workers[slot] ||
      refs[slot].consent.current !== control ||
      !inside(control) ||
      refs[slot].instruction.current?.value !== latest.workers[slot].instruction
    )
      return
    publish(replaceWorker(latest, slot, { ...latest.workers[slot], acknowledged: control.checked }))
  }

  async function start(item: Card, button: HTMLButtonElement) {
    if (
      startRef.current !== button ||
      !inside(button) ||
      item.phase !== 'ready' ||
      live(item.grant) !== item ||
      !approved(item)
    )
      return
    const grant = item.grant
    const input = startParallelDraftCoding.params.safeParse({
      projectId: grant.projectId,
      groupId: crypto.randomUUID(),
      sequence: nextCodingSequence(grant.connection),
      approvedText: grant.target.selection.text,
      tasks: slots.map((slot) => ({
        instruction: item.workers[slot].instruction,
        acknowledged: true,
      })),
    })
    if (!input.success || !reserveCodingRunId(grant.connection, input.data.groupId)) {
      stop('unavailable')
      return
    }
    const pending: Card = {
      ...item,
      phase: 'running',
      groupId: input.data.groupId,
      workers: {
        a: { ...item.workers.a, phase: 'starting' },
        b: { ...item.workers.b, phase: 'starting' },
      },
    }
    publish(pending)
    if (live(grant) !== pending || !approved(pending)) {
      if (held.current?.grant === grant) stop('uncertain')
      return
    }
    try {
      const response = await client.rpc.call(startParallelDraftCoding, input.data)
      let latest = live(grant)
      if (
        !latest ||
        latest.groupId !== pending.groupId ||
        latest.phase !== 'running' ||
        !slots.some((slot) => latest?.workers[slot] === pending.workers[slot])
      )
        return
      const result = startParallelDraftCoding.result.safeParse(response)
      if (!result.success || result.data.groupId !== pending.groupId || !approved(latest)) {
        stop('uncertain')
        return
      }
      // Cancelled workers have a different object lease. Never revive them from the group reply.
      for (const [index, slot] of slots.entries()) {
        if (latest.workers[slot] !== pending.workers[slot]) continue
        const resultWorker = result.data.workers[index]!
        const previous = latest.workers[slot]
        latest = replaceWorker(
          latest,
          slot,
          resultWorker.kind === 'read_requested'
            ? {
                ...previous,
                phase: 'awaiting',
                firstUsage: measuredCodingStage(true, resultWorker.usage),
              }
            : {
                ...previous,
                phase: 'unavailable',
                firstUsage: unavailable,
                secondUsage: unavailable,
              },
        )
      }
      publish(latest)
    } catch {
      const latest = live(grant)
      if (
        latest &&
        latest.groupId === pending.groupId &&
        slots.some((slot) => latest.workers[slot] === pending.workers[slot])
      )
        stop('uncertain')
    }
  }

  function failWorker(grant: Grant, slot: Slot, expected: Worker) {
    const latest = liveWorker(grant, slot, expected)
    if (!latest?.groupId) return
    publish(
      replaceWorker(latest, slot, {
        ...expected,
        phase: 'unavailable',
        secondUsage: unavailable,
        candidate: null,
      }),
    )
    sendCancel(grant, latest.groupId, slot)
  }

  async function advance(item: Card, slot: Slot, button: HTMLButtonElement) {
    const worker = item.workers[slot]
    const grant = item.grant
    const latest = liveWorker(grant, slot, worker)
    if (
      !latest?.groupId ||
      worker.phase !== 'awaiting' ||
      refs[slot].advance.current !== button ||
      !inside(button)
    )
      return
    if (!approved(latest)) {
      stop('uncertain')
      return
    }
    const groupId = latest.groupId
    const pending: Worker = { ...worker, phase: 'advancing' }
    publish(replaceWorker(latest, slot, pending))
    const checked = liveWorker(grant, slot, pending)
    if (!checked || !approved(checked)) {
      if (held.current?.grant === grant) stop('uncertain')
      return
    }
    try {
      const response = await client.rpc.call(advanceParallelDraftCoding, { groupId, slot })
      const current = liveWorker(grant, slot, pending)
      if (!current) return
      if (!approved(current)) {
        stop('uncertain')
        return
      }
      const result = advanceParallelDraftCoding.result.safeParse(response)
      if (
        !result.success ||
        result.data.groupId !== groupId ||
        result.data.slot !== slot ||
        result.data.oldText !== grant.target.selection.text
      ) {
        failWorker(grant, slot, pending)
        return
      }
      // Validate literal replacement feasibility without creating any offer or mutating the draft.
      const compatible = grant.target.prepare(result.data.newText)?.permits() === true
      const exact = liveWorker(grant, slot, pending)
      if (!exact) return
      const usage = measuredCodingStage(true, result.data.usage)
      publish(
        replaceWorker(exact, slot, {
          ...pending,
          phase: compatible ? 'proposal' : 'unavailable',
          candidate: compatible ? result.data.newText : null,
          secondUsage: usage,
        }),
      )
    } catch {
      failWorker(grant, slot, pending)
    }
  }

  function cancelWorker(item: Card, slot: Slot, button: HTMLButtonElement) {
    const worker = item.workers[slot]
    const latest = liveWorker(item.grant, slot, worker)
    if (
      !latest?.groupId ||
      !pendingWorker(worker) ||
      refs[slot].cancel.current !== button ||
      !inside(button)
    )
      return
    // Local cancellation is synchronous. The provider transport may still be draining or billed.
    publish(
      replaceWorker(latest, slot, {
        ...worker,
        phase: 'cancelled',
        candidate: null,
        firstUsage: null,
        secondUsage: null,
      }),
    )
    sendCancel(item.grant, latest.groupId, slot)
  }

  function choose(item: Card, slot: Slot, button: HTMLButtonElement) {
    const latest = liveWorker(item.grant, slot, item.workers[slot])
    if (
      !latest ||
      !canChoose(latest, slot) ||
      refs[slot].choose.current !== button ||
      !inside(button) ||
      !approved(latest)
    )
      return
    const candidate = latest.workers[slot].candidate
    if (candidate === null) return
    // Reserve the one choice and discard both candidate payloads BEFORE the private broker call.
    const chosen: Card = {
      ...latest,
      phase: 'chosen',
      chosen: slot,
      offer: null,
      workers: {
        a: { ...latest.workers.a, candidate: null },
        b: { ...latest.workers.b, candidate: null },
      },
    }
    held.current = chosen
    const grant = chosen.grant
    const offer = grant.broker.offer(
      grant.projectId,
      client,
      candidate,
      () => held.current === chosen && permits(grant) && approved(chosen),
    )
    if (!offer || held.current !== chosen || !permits(grant)) {
      if (held.current === chosen) stop('uncertain')
      return
    }
    chosen.offer = offer
    setCard(chosen)
  }

  function close(item: Card, button: HTMLButtonElement) {
    if (closeRef.current === button && inside(button) && live(item.grant)) retire()
  }
  function apply(item: Card, button: HTMLButtonElement) {
    if (
      item.phase !== 'chosen' ||
      !item.offer ||
      applyRef.current !== button ||
      !inside(button) ||
      live(item.grant) !== item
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

  return {
    active: card !== null,
    retire,
    selectionChanged() {
      if (held.current && !permits(held.current.grant)) retire()
    },
    controls:
      props.available && handoff && projectId && !card ? (
        <Button
          ref={openRef}
          type="button"
          size="sm"
          variant="secondary"
          className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
          onClick={(event) => void open(event.currentTarget)}
        >
          {t(`${labels}.open`)}
        </Button>
      ) : null,
    content: (
      <>
        {notice && <p role="status">{t(`${labels}.${notice}`)}</p>}
        {card && (
          <ParallelDraftCodingCard
            card={card}
            refs={refs}
            startRef={startRef}
            closeRef={closeRef}
            applyRef={applyRef}
            changeInstruction={(slot, control) => changeInstruction(card, slot, control)}
            changeConsent={(slot, control) => changeConsent(card, slot, control)}
            start={(button) => void start(card, button)}
            advance={(slot, button) => void advance(card, slot, button)}
            cancelWorker={(slot, button) => cancelWorker(card, slot, button)}
            choose={(slot, button) => choose(card, slot, button)}
            close={(button) => close(card, button)}
            apply={(button) => apply(card, button)}
          />
        )}
      </>
    ),
  }
}
