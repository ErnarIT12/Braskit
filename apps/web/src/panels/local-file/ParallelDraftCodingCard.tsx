import { DRAFT_CODING_MAX_INSTRUCTION_UNITS } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { DraftCodingProposalPreview, DraftCodingTextPreview } from './DraftCodingTextPreview.tsx'
import { DraftCodingUsage } from './DraftCodingUsage.tsx'
import {
  canChoose,
  pendingWorker,
  slots,
  validTasks,
  type Card,
  type Slot,
  type WorkerRefs,
} from './parallel-draft-coding-model.ts'

const wrap = 'h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere'
const labels = 'panel.localFile.parallel' as const

type Props = {
  card: Card
  refs: Record<Slot, WorkerRefs>
  startRef: RefObject<HTMLButtonElement | null>
  closeRef: RefObject<HTMLButtonElement | null>
  applyRef: RefObject<HTMLButtonElement | null>
  changeInstruction(slot: Slot, control: HTMLTextAreaElement): void
  changeConsent(slot: Slot, control: HTMLInputElement): void
  start(button: HTMLButtonElement): void
  advance(slot: Slot, button: HTMLButtonElement): void
  cancelWorker(slot: Slot, button: HTMLButtonElement): void
  choose(slot: Slot, button: HTMLButtonElement): void
  close(button: HTMLButtonElement): void
  apply(button: HTMLButtonElement): void
}

export function ParallelDraftCodingCard(props: Props) {
  const { card, refs } = props
  const { t } = useTranslation()
  const workerName = (slot: Slot) => t(slot === 'a' ? `${labels}.workerA` : `${labels}.workerB`)
  const editable = card.phase === 'ready'
  const hasPending = slots.some((slot) => pendingWorker(card.workers[slot]))
  return (
    <section
      aria-label={t(`${labels}.title`)}
      className="grid min-w-0 gap-3 rounded-(--bk-radius) border border-border p-3"
    >
      <h2 className="font-semibold">{t(`${labels}.title`)}</h2>
      <p className="text-muted">{t(`${labels}.disclosure`)}</p>
      <DraftCodingTextPreview kind="selected" text={card.grant.target.selection.text} />
      <p role="status">
        {card.chosen
          ? t(`${labels}.chosen`, { worker: workerName(card.chosen) })
          : t(`${labels}.${card.phase}`)}
      </p>
      {card.phase !== 'checking' && card.phase !== 'notConfigured' && (
        <div className="grid min-w-0 gap-2">
          {slots.map((slot) => {
            const worker = card.workers[slot]
            const name = workerName(slot)
            const controls = refs[slot]
            return (
              <section
                key={slot}
                aria-label={name}
                className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border bg-surface p-2"
              >
                <h3 className="font-semibold">{name}</h3>
                <p role="status" className="text-muted wrap-anywhere">
                  {t(`${labels}.workerStatus.${worker.phase}`)}
                </p>
                <label className="grid min-w-0 gap-1">
                  {t(`${labels}.instruction`, { worker: name })}
                  <textarea
                    ref={controls.instruction}
                    spellCheck={false}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    className="min-w-0 resize-y rounded-(--bk-radius) border border-border p-2"
                    value={worker.instruction}
                    disabled={!editable}
                    maxLength={DRAFT_CODING_MAX_INSTRUCTION_UNITS}
                    onChange={(event) => props.changeInstruction(slot, event.currentTarget)}
                  />
                </label>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    ref={controls.consent}
                    checked={worker.acknowledged}
                    disabled={!editable}
                    onChange={(event) => props.changeConsent(slot, event.currentTarget)}
                  />
                  <span>{t(`${labels}.consent`, { worker: name })}</span>
                </label>
                {worker.firstUsage && (
                  <DraftCodingUsage first={worker.firstUsage} second={worker.secondUsage} />
                )}
                {card.phase === 'running' && worker.candidate !== null && (
                  <div className="min-w-0">
                    <pre
                      role="region"
                      tabIndex={0}
                      aria-label={t(`${labels}.candidate`, { worker: name })}
                      className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-(--bk-radius) border border-border p-2 font-mono text-sm"
                    >
                      {worker.candidate}
                    </pre>
                    <details>
                      <summary>{t('panel.localFile.coding.escaped')}</summary>
                      <pre className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere font-mono text-sm">
                        {JSON.stringify(worker.candidate)}
                      </pre>
                    </details>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {worker.phase === 'awaiting' && (
                    <Button
                      ref={controls.advance}
                      type="button"
                      className={wrap}
                      onClick={(event) => props.advance(slot, event.currentTarget)}
                    >
                      {t(`${labels}.continue`, { worker: name })}
                    </Button>
                  )}
                  {pendingWorker(worker) && (
                    <Button
                      ref={controls.cancel}
                      type="button"
                      variant="secondary"
                      className={wrap}
                      onClick={(event) => props.cancelWorker(slot, event.currentTarget)}
                    >
                      {t(`${labels}.cancelWorker`, { worker: name })}
                    </Button>
                  )}
                  {card.phase === 'running' && worker.phase === 'proposal' && (
                    <Button
                      ref={controls.choose}
                      type="button"
                      className={wrap}
                      disabled={!canChoose(card, slot)}
                      onClick={(event) => props.choose(slot, event.currentTarget)}
                    >
                      {t(`${labels}.choose`, { worker: name })}
                    </Button>
                  )}
                </div>
              </section>
            )
          })}
        </div>
      )}
      {editable && <p className="text-muted">{t(`${labels}.distinct`)}</p>}
      {card.phase === 'running' && <p className="text-muted">{t(`${labels}.chooseHint`)}</p>}
      {card.phase === 'chosen' && card.offer && (
        <DraftCodingProposalPreview {...card.offer.preview} />
      )}
      <div className="flex flex-wrap gap-2">
        {editable && (
          <Button
            ref={props.startRef}
            type="button"
            className={wrap}
            disabled={!validTasks(card)}
            onClick={(event) => props.start(event.currentTarget)}
          >
            {t(`${labels}.start`)}
          </Button>
        )}
        {card.phase === 'chosen' && card.offer && (
          <Button
            ref={props.applyRef}
            type="button"
            className={wrap}
            onClick={(event) => props.apply(event.currentTarget)}
          >
            {t(`${labels}.apply`)}
          </Button>
        )}
        <Button
          ref={props.closeRef}
          type="button"
          variant="secondary"
          className={wrap}
          onClick={(event) => props.close(event.currentTarget)}
        >
          {t(hasPending ? `${labels}.cancelAll` : `${labels}.close`)}
        </Button>
      </div>
    </section>
  )
}
