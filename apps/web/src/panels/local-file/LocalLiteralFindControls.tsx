import { Button } from '@braskit/ui'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { FIND_LITERAL_LIMIT } from './find-literal.ts'
import type { View } from './find-view.ts'

export function LocalLiteralFindControls({
  view,
  selectedIndex,
  matchCount,
  queryRef,
  replacementRef,
  open,
  close,
  changeLiteral,
  navigate,
  replace,
}: {
  view: Pick<View, 'open' | 'query' | 'replacement' | 'feedback'>
  selectedIndex: number
  matchCount: number
  queryRef: RefObject<HTMLInputElement | null>
  replacementRef: RefObject<HTMLInputElement | null>
  open(control: HTMLElement): void
  close(control: HTMLElement): void
  changeLiteral(control: HTMLInputElement, key: 'query' | 'replacement'): void
  navigate(direction: 1 | -1, control: HTMLElement): void
  replace(control: HTMLElement): void
}) {
  const { t } = useTranslation()
  return view.open ? (
    <div
      role="group"
      aria-label={t('panel.localFile.find.group')}
      className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border p-2"
    >
      <label className="grid min-w-0 gap-1">
        {t('panel.localFile.find.query')}
        <input
          ref={queryRef}
          value={view.query}
          maxLength={FIND_LITERAL_LIMIT}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          onChange={(event) => changeLiteral(event.currentTarget, 'query')}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              navigate(event.shiftKey ? -1 : 1, event.currentTarget)
            }
          }}
          className="min-w-0 rounded-(--bk-radius) border border-border bg-bg p-1"
        />
      </label>
      <p role="status">
        {!view.query
          ? t('panel.localFile.find.empty')
          : matchCount === 0
            ? t('panel.localFile.find.noMatches')
            : selectedIndex < 0
              ? t('panel.localFile.find.count', { count: matchCount })
              : t('panel.localFile.find.position', {
                  index: selectedIndex + 1,
                  count: matchCount,
                })}
      </p>
      <div className="flex flex-wrap gap-1">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
          disabled={!matchCount}
          onClick={(event) => navigate(-1, event.currentTarget)}
        >
          {t('panel.localFile.find.previous')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
          disabled={!matchCount}
          onClick={(event) => navigate(1, event.currentTarget)}
        >
          {t('panel.localFile.find.next')}
        </Button>
      </div>
      <label className="grid min-w-0 gap-1">
        {t('panel.localFile.find.replacement')}
        <input
          ref={replacementRef}
          value={view.replacement}
          maxLength={FIND_LITERAL_LIMIT}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          onChange={(event) => changeLiteral(event.currentTarget, 'replacement')}
          className="min-w-0 rounded-(--bk-radius) border border-border bg-bg p-1"
        />
      </label>
      <div className="flex flex-wrap gap-1">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
          disabled={selectedIndex < 0}
          onClick={(event) => replace(event.currentTarget)}
        >
          {t('panel.localFile.find.replace')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
          onClick={(event) => close(event.currentTarget)}
        >
          {t('panel.localFile.find.close')}
        </Button>
      </div>
      {view.feedback && <p role="status">{t(`panel.localFile.find.${view.feedback}`)}</p>}
    </div>
  ) : (
    <div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
        onClick={(event) => open(event.currentTarget)}
      >
        {t('panel.localFile.find.open')}
      </Button>
    </div>
  )
}
