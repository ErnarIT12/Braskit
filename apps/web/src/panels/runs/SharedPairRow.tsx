import {
  DRAFT_CODING_MAX_INSTRUCTION_UNITS,
  DRAFT_CODING_MAX_TEXT_UNITS,
  startParallelDraftCoding,
  advanceParallelDraftCoding,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { useLayoutEffect, useReducer, useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { nextCodingSequence, reserveCodingRunId } from '../local-file/draft-coding-common.ts'
import { DraftCodingTextPreview } from '../local-file/DraftCodingTextPreview.tsx'
import { DraftCodingUsage } from '../local-file/DraftCodingUsage.tsx'
import { useWorkerRefs } from '../local-file/parallel-draft-coding-model.ts'
import { visible } from './runs-read-gate.ts'
import {
  emptyForm,
  validForm,
  starting,
  outstanding,
  stopWorkers,
  seats,
  type Entry,
  type Form,
  type Group,
  type Seat,
  type Workspace,
} from './shared-pair-model.ts'

const labels = 'panel.runs.sharedPairs' as const
const wrap = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'
const inputClass = 'min-w-0 resize-y rounded-(--bk-radius) border border-border bg-surface p-2'

export function SharedPairRow({
  entry,
  workspace,
  permitsEntry,
  remove,
}: {
  entry: Entry
  workspace: Workspace
  permitsEntry(): boolean
  remove(): void
}) {
  const { t } = useTranslation()
  const [, paint] = useReducer((v: number) => v + 1, 0)
  const root = useRef<HTMLElement>(null),
    text = useRef<HTMLTextAreaElement>(null),
    begin = useRef<HTMLButtonElement>(null),
    discard = useRef<HTMLButtonElement>(null)
  const controls = { a: useWorkerRefs(), b: useWorkerRefs() }
  const form = useRef<Form>(emptyForm()),
    group = useRef<Group | null>(null)
  const mounted = useRef(false),
    failed = useRef(false)
  const { client } = workspace
  useLayoutEffect(() => {
    mounted.current = true
    function revoke() {
      mounted.current = false
      const old = group.current
      group.current = null
      form.current = emptyForm()
      if (old) stopWorkers(client, old, 'all')
    }
    entry.revoke = revoke
    return () => {
      revoke()
      if (entry.revoke === revoke) entry.revoke = null
    }
  }, [entry, client])

  function owns(node: HTMLElement | null, ref: RefObject<HTMLElement | null>) {
    const box = root.current
    return (
      mounted.current &&
      !!node &&
      ref.current === node &&
      !!box &&
      node.isConnected &&
      node.ownerDocument === window.document &&
      box.dataset.pairProject === entry.project.id &&
      workspace.contains(box) &&
      box.contains(node)
    )
  }
  function permits() {
    return (
      mounted.current && permitsEntry() && workspace.permits() && permitsEntry() && mounted.current
    )
  }
  function gesture(node: HTMLElement, ref: RefObject<HTMLElement | null>) {
    return owns(node, ref) && visible(node) && permits() && owns(node, ref)
  }
  const displayedForm = form.current,
    displayedGroup = group.current
  function change(
    kind: 'text' | 'task' | 'consent',
    seat: Seat,
    node: HTMLTextAreaElement | HTMLInputElement,
  ) {
    const ref =
      kind === 'text' ? text : kind === 'task' ? controls[seat].instruction : controls[seat].consent
    if (!gesture(node, ref) || group.current || form.current !== displayedForm) return
    const next: Form = {
      ...displayedForm,
      tasks: { ...displayedForm.tasks },
      consents: { ...displayedForm.consents },
    }
    if (kind === 'consent') {
      next.consents[seat] = (node as HTMLInputElement).checked
      if (
        next.consents[seat] &&
        (!owns(text.current, text) ||
          !owns(controls[seat].instruction.current, controls[seat].instruction) ||
          text.current?.value !== displayedForm.text ||
          controls[seat].instruction.current?.value !== displayedForm.tasks[seat])
      )
        return
    } else {
      const value = node.value
      if (kind === 'text') {
        next.text = value
        next.consents = { a: false, b: false }
      } else {
        next.tasks[seat] = value
        next.consents[seat] = false
      }
    }
    if (!gesture(node, ref) || group.current || form.current !== displayedForm) return
    form.current = next
    failed.current = false
    paint()
  }
  function captureFields() {
    return {
      text: text.current,
      a: controls.a.instruction.current,
      b: controls.b.instruction.current,
      ca: controls.a.consent.current,
      cb: controls.b.consent.current,
    }
  }
  function values(f: Form, fields: ReturnType<typeof captureFields>, readNative = false) {
    function same() {
      return (
        owns(fields.text, text) &&
        owns(fields.a, controls.a.instruction) &&
        owns(fields.b, controls.b.instruction) &&
        owns(fields.ca, controls.a.consent) &&
        owns(fields.cb, controls.b.consent)
      )
    }
    if (!same()) return false
    if (readNative) {
      // A field accessor can mutate a previously inspected control without a React change.
      // Confirm the actual native values and the same captured controls immediately before sending.
      const value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.get
      const checked = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.get
      return (
        !!value &&
        !!checked &&
        Reflect.apply(value, fields.text, []) === f.text &&
        Reflect.apply(value, fields.a, []) === f.tasks.a &&
        Reflect.apply(value, fields.b, []) === f.tasks.b &&
        Reflect.apply(checked, fields.ca, []) === f.consents.a &&
        Reflect.apply(checked, fields.cb, []) === f.consents.b &&
        same()
      )
    }
    return (
      fields.text?.value === f.text &&
      fields.a?.value === f.tasks.a &&
      fields.b?.value === f.tasks.b &&
      fields.ca?.checked === f.consents.a &&
      fields.cb?.checked === f.consents.b &&
      same()
    )
  }
  function current(run: Group) {
    return group.current === run && form.current === run.form && permits() && group.current === run
  }
  async function start(source: HTMLButtonElement) {
    const f = displayedForm,
      fields = captureFields()
    const ready = () =>
      !group.current &&
      form.current === f &&
      gesture(source, begin) &&
      values(f, fields) &&
      permits() &&
      owns(source, begin) &&
      form.current === f &&
      !group.current
    let claimed: Group | null = null
    try {
      if (!validForm(f) || !ready()) return
      const rpc = client.rpc,
        call = rpc.call,
        groupId = crypto.randomUUID()
      const input = startParallelDraftCoding.params.safeParse({
        projectId: entry.project.id,
        groupId,
        sequence: nextCodingSequence(workspace.connection),
        approvedText: f.text,
        tasks: [
          { instruction: f.tasks.a, acknowledged: f.consents.a },
          { instruction: f.tasks.b, acknowledged: f.consents.b },
        ],
      })
      if (!input.success || !ready()) return
      if (!reserveCodingRunId(workspace.connection, groupId)) {
        failed.current = true
        paint()
        return
      }
      const run: Group = {
        id: groupId,
        form: f,
        connection: workspace.connection,
        sent: false,
        workers: { a: starting(), b: starting() },
        stopped: new Set(),
      }
      group.current = claimed = run
      failed.current = false
      paint()
      if (
        !gesture(source, begin) ||
        !values(f, fields) ||
        !current(run) ||
        !owns(source, begin) ||
        group.current !== run ||
        run.stopped.size !== 0 ||
        !workspace.current() ||
        !values(f, fields, true) ||
        group.current !== run ||
        form.current !== f ||
        run.stopped.size !== 0 ||
        !mounted.current ||
        !owns(source, begin) ||
        !workspace.local()
      ) {
        if (group.current === run) {
          group.current = null
          failed.current = true
          paint()
        }
        return
      }
      run.sent = true
      const value = await Reflect.apply(call, rpc, [startParallelDraftCoding, input.data])
      if (!current(run)) return
      const result = startParallelDraftCoding.result.safeParse(value)
      if (!current(run)) return
      if (!result.success || result.data.groupId !== run.id) throw Error('unconfirmed')
      seats.forEach((seat, index) => {
        const w = run.workers[seat],
          actual = result.data.workers[index]
        if (w.phase !== 'starting') return
        w.phase = actual?.kind === 'read_requested' ? 'awaiting' : 'unavailable'
        w.first = actual?.kind === 'read_requested' ? actual.usage : null
      })
      paint()
    } catch {
      if (claimed && current(claimed)) {
        for (const seat of seats)
          if (claimed.workers[seat].phase === 'starting') claimed.workers[seat].phase = 'uncertain'
        paint()
      } else if (!claimed && mounted.current && form.current === f) {
        failed.current = true
        paint()
      }
    }
  }
  async function advance(seat: Seat, source: HTMLButtonElement) {
    const run = displayedGroup,
      ref = controls[seat].advance
    if (!run) return
    const w = run.workers[seat],
      fields = captureFields()
    const live = () =>
      current(run) &&
      values(run.form, fields) &&
      gesture(source, ref) &&
      group.current === run &&
      !run.stopped.has(seat)
    try {
      if (w.phase !== 'awaiting' || !live()) return
      const rpc = client.rpc,
        call = rpc.call
      if (!live() || w.phase !== 'awaiting') return
      w.phase = 'advancing'
      paint()
      if (
        !live() ||
        w.phase !== 'advancing' ||
        !workspace.current() ||
        !values(run.form, fields, true) ||
        group.current !== run ||
        form.current !== run.form ||
        run.stopped.has(seat) ||
        w.phase !== 'advancing' ||
        !mounted.current ||
        !owns(source, ref) ||
        !workspace.local()
      ) {
        if (group.current === run && w.phase === 'advancing') {
          w.phase = 'uncertain'
          paint()
        }
        return
      }
      const value = await Reflect.apply(call, rpc, [
        advanceParallelDraftCoding,
        { groupId: run.id, slot: seat },
      ])
      if (!current(run) || w.phase !== 'advancing') return
      const result = advanceParallelDraftCoding.result.safeParse(value)
      if (!current(run) || run.stopped.has(seat)) return
      if (
        !result.success ||
        result.data.groupId !== run.id ||
        result.data.slot !== seat ||
        result.data.oldText !== run.form.text
      )
        throw Error('unconfirmed')
      w.phase = 'proposal'
      w.proposal = result.data.newText
      w.second = result.data.usage
      paint()
    } catch {
      if (current(run) && w.phase === 'advancing') {
        w.phase = 'uncertain'
        paint()
      }
    }
  }
  function cancel(seat: Seat, source: HTMLButtonElement) {
    if (
      !displayedGroup ||
      !gesture(source, controls[seat].cancel) ||
      !current(displayedGroup) ||
      !owns(source, controls[seat].cancel) ||
      group.current !== displayedGroup
    )
      return
    stopWorkers(client, displayedGroup, seat)
    if (mounted.current) paint()
  }

  const editable = !displayedGroup
  return (
    <section
      ref={root}
      data-pair-project={entry.project.id}
      aria-label={t(`${labels}.row`, { number: entry.number, name: entry.project.name })}
      className="grid min-w-0 gap-3 rounded-(--bk-radius) border border-border p-3"
    >
      <h4 className="font-semibold wrap-anywhere" dir="auto">
        {t(`${labels}.row`, { number: entry.number, name: entry.project.name })}
      </h4>
      <label className="grid min-w-0 gap-1">
        {t(`${labels}.text`)}
        <textarea
          ref={text}
          value={displayedForm.text}
          maxLength={DRAFT_CODING_MAX_TEXT_UNITS}
          disabled={!editable}
          className={inputClass}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => change('text', 'a', e.currentTarget)}
        />
      </label>
      {!editable && <DraftCodingTextPreview kind="old" text={displayedForm.text} />}
      {seats.map((seat) => {
        const name = seat.toUpperCase(),
          w = displayedGroup?.workers[seat],
          refs = controls[seat]
        return (
          <section
            key={seat}
            aria-label={t(`${labels}.worker`, { name })}
            className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border bg-surface p-2"
          >
            <h5 className="font-semibold">{t(`${labels}.worker`, { name })}</h5>
            <label className="grid min-w-0 gap-1">
              {t(`${labels}.task`, { name })}
              <textarea
                ref={refs.instruction}
                value={displayedForm.tasks[seat]}
                maxLength={DRAFT_CODING_MAX_INSTRUCTION_UNITS}
                disabled={!editable}
                className={inputClass}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => change('task', seat, e.currentTarget)}
              />
            </label>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                ref={refs.consent}
                checked={displayedForm.consents[seat]}
                disabled={!editable}
                onChange={(e) => change('consent', seat, e.currentTarget)}
              />
              <span>{t(`${labels}.consent`, { name })}</span>
            </label>
            {w && (
              <p role="status" className="text-sm">
                {t(`${labels}.phase.${w.phase}`)}
              </p>
            )}
            {w?.first && <DraftCodingUsage first={w.first} second={w.second} />}
            {w?.phase === 'proposal' && w.proposal !== null && (
              <DraftCodingTextPreview kind="next" text={w.proposal} />
            )}
            {w && (
              <div className="flex flex-wrap gap-2">
                {(w.phase === 'awaiting' || w.phase === 'advancing') && (
                  <Button
                    type="button"
                    ref={refs.advance}
                    size="sm"
                    className={wrap}
                    disabled={w.phase !== 'awaiting'}
                    onClick={(e) => void advance(seat, e.currentTarget)}
                  >
                    {t(`${labels}.continue`, { name })}
                  </Button>
                )}
                {outstanding(w) && (
                  <Button
                    type="button"
                    ref={refs.cancel}
                    size="sm"
                    variant="secondary"
                    className={wrap}
                    onClick={(e) => cancel(seat, e.currentTarget)}
                  >
                    {t(`${labels}.stop`, { name })}
                  </Button>
                )}
              </div>
            )}
          </section>
        )
      })}
      {failed.current && <p role="status">{t(`${labels}.changed`)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={begin}
          type="button"
          size="sm"
          className={wrap}
          disabled={!editable || !validForm(displayedForm)}
          onClick={(e) => void start(e.currentTarget)}
        >
          {t(`${labels}.start`)}
        </Button>
        <Button
          ref={discard}
          type="button"
          size="sm"
          className={wrap}
          variant="secondary"
          onClick={(e) => {
            if (gesture(e.currentTarget, discard)) remove()
          }}
        >
          {t(`${labels}.discard`)}
        </Button>
      </div>
    </section>
  )
}
