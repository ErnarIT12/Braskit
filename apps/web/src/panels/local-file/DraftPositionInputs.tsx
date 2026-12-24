import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'

export function DraftPositionInputs({
  line,
  column,
  lineRef,
  columnRef,
  change,
}: {
  line: string
  column: string
  lineRef: RefObject<HTMLInputElement | null>
  columnRef: RefObject<HTMLInputElement | null>
  change(control: HTMLInputElement, key: 'line' | 'column'): void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      {(
        [
          { key: 'line', ref: lineRef, value: line },
          { key: 'column', ref: columnRef, value: column },
        ] as const
      ).map((entry) => (
        <label key={entry.key} className="grid min-w-24 flex-1 gap-1">
          {t(`panel.localFile.position.${entry.key}`)}
          <input
            ref={entry.ref}
            type="text"
            inputMode="numeric"
            maxLength={5}
            autoComplete="off"
            className="min-w-0 w-full rounded-(--bk-radius) border border-border bg-bg p-1"
            value={entry.value}
            onChange={(event) => change(event.currentTarget, entry.key)}
          />
        </label>
      ))}
    </div>
  )
}
