import { Button } from '@braskit/ui'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { DraftPositionInputs } from './DraftPositionInputs.tsx'
import type { DraftPosition, DraftRange } from './draft-position.ts'
const wrap = 'h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere'

export function DraftPositionControls({
  leaseId,
  position,
  canGo,
  form,
  lineRef,
  columnRef,
  open,
  cancel,
  change,
  jump,
  compositionStart,
  compositionEnd,
}: {
  leaseId: number
  position: { range: DraftRange; start: DraftPosition; end: DraftPosition } | null
  canGo: boolean
  form: { id: number; line: string; column: string; invalid: boolean } | null
  lineRef: RefObject<HTMLInputElement | null>
  columnRef: RefObject<HTMLInputElement | null>
  open(control: HTMLElement): boolean
  cancel(control: HTMLElement): boolean
  change(control: HTMLInputElement, key: 'line' | 'column'): void
  jump(control: HTMLFormElement): void
  compositionStart(): void
  compositionEnd(): void
}) {
  const { t } = useTranslation()
  const status =
    position === null
      ? t('panel.localFile.position.inactive')
      : position.range.start === position.range.end
        ? t('panel.localFile.position.caret', position.start)
        : t('panel.localFile.position.selection', {
            startLine: position.start.line,
            startColumn: position.start.column,
            endLine: position.end.line,
            endColumn: position.end.column,
          })
  return (
    <div className="grid min-w-0 gap-1 border-t border-border pt-2 text-xs">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p
          role="status"
          aria-live="off"
          aria-label={t('panel.localFile.position.label')}
          className="min-w-0 text-muted wrap-anywhere"
        >
          {status}
        </p>
        {!form && (
          <Button
            key={leaseId}
            type="button"
            size="sm"
            variant="secondary"
            className={wrap}
            disabled={!canGo}
            onClick={(event) => open(event.currentTarget)}
          >
            {t('panel.localFile.position.open')}
          </Button>
        )}
      </div>
      {form && (
        <form
          key={form.id}
          aria-label={t('panel.localFile.position.form')}
          className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border p-2"
          onSubmit={(event) => {
            event.preventDefault()
            jump(event.currentTarget)
          }}
          onCompositionStart={compositionStart}
          onCompositionEnd={compositionEnd}
          onKeyDown={(event) => {
            if (
              event.key === 'Escape' &&
              !event.nativeEvent.isComposing &&
              cancel(event.currentTarget)
            ) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
        >
          <p className="text-muted">{t('panel.localFile.position.hint')}</p>
          <DraftPositionInputs
            line={form.line}
            column={form.column}
            lineRef={lineRef}
            columnRef={columnRef}
            change={change}
          />
          {form.invalid && (
            <p role="alert" className="text-error">
              {t('panel.localFile.position.invalid')}
            </p>
          )}
          <div className="flex flex-wrap gap-1">
            <Button type="submit" size="sm" className={wrap}>
              {t('panel.localFile.position.go')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className={wrap}
              onClick={(event) => cancel(event.currentTarget)}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
