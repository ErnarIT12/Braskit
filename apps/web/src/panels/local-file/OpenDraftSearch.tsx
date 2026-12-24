import { Button } from '@braskit/ui'
import type { PanelHostApi, PanelWindowLocation } from '@braskit/workbench'
import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { textareaDisplayValue } from '../../review-handoff/model.ts'
import { FIND_LITERAL_LIMIT, validLiteral } from './find-literal.ts'
import { focusTextareaSurface, selectTextareaSurface } from './draft-surface.ts'
import { useDraftNavigationScope } from './use-draft-navigation-scope.ts'
import { invokePositionAction } from './draft-position-native.ts'
import { ownsQueryFocus } from './query-focus.ts'
import { searchOpenDrafts, type DraftHit, type SearchableDraft } from './search-open-drafts.ts'

type View = { owner: object; query: string; invalid: boolean }
type Jump<T extends SearchableDraft> = {
  revision: number
  view: View
  files: readonly T[]
  hit: DraftHit<T>
  control: HTMLButtonElement
}
const wrap = 'h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere'

/** A navigation action within the existing in-memory working set. No reads or edits. */
export function useOpenDraftSearch<T extends SearchableDraft>(props: {
  owner: object
  root: RefObject<HTMLElement | null>
  draftRef: RefObject<HTMLTextAreaElement | null>
  location: PanelWindowLocation | undefined
  visibility: PanelHostApi['panelVisibility']
  files: readonly T[] | undefined
  file: T | null
  canUse(): boolean
  switchTo(index: number, permit: () => boolean): boolean
  retireSelection(): void
}) {
  const { t } = useTranslation()
  const [view, setView] = useState<View | null>(null)
  const held = useRef<View | null>(null)
  const pending = useRef<Jump<T> | null>(null)
  const pendingFocus = useRef<{
    view: View
    revision: number
    scopeId: number
    file: T
    origin: Element | null
  } | null>(null)
  const queryInput = useRef<HTMLInputElement>(null)
  const [revision, setRevision] = useState(0)
  const currentRevision = useRef(0)
  // Revoke both captured callbacks and their DOM targets on unrelated editor changes.
  // A deliberate result jump keeps its lease through exactly its own index transition.
  const invalidateResults = useCallback(() => {
    pending.current = null
    pendingFocus.current = null
    const next = ++currentRevision.current
    setRevision(next)
  }, [])
  const publish = useCallback(
    (next: View | null) => {
      held.current = next
      invalidateResults()
      setView(next)
    },
    [invalidateResults],
  )
  const clear = useCallback(() => publish(null), [publish])
  const scope = useDraftNavigationScope(props.location, props.visibility, clear)
  const shown = props.file && view?.owner === props.owner ? view : null
  const open = shown !== null
  const result = useMemo(
    () => searchOpenDrafts(props.files ?? [], shown && !shown.invalid ? shown.query : ''),
    [props.files, shown],
  )

  function inside(element: HTMLElement | null): element is HTMLElement {
    const root = props.root.current
    return (
      !!root?.isConnected &&
      root.ownerDocument === window.document &&
      !!element?.isConnected &&
      element.ownerDocument === window.document &&
      root.contains(element) &&
      !element.closest('[hidden]') &&
      !element.matches(':disabled')
    )
  }
  function live(control: HTMLElement | null): boolean {
    const current = () => scope.current() && revision === currentRevision.current && inside(control)
    try {
      return current() && props.canUse() && scope.permits() && current()
    } catch {
      return false
    }
  }
  function valid(ticket: Jump<T>) {
    const input = queryInput.current,
      { hit } = ticket
    const exact = () =>
      scope.current() &&
      ticket.revision === currentRevision.current &&
      ticket.revision === revision &&
      shown === ticket.view &&
      held.current === ticket.view &&
      ticket.view.owner === props.owner &&
      !ticket.view.invalid &&
      queryInput.current === input &&
      inside(input) &&
      props.files === ticket.files &&
      ticket.files[hit.fileIndex] === hit.file
    try {
      return (
        exact() &&
        live(ticket.control) &&
        exact() &&
        input?.value === ticket.view.query &&
        textareaDisplayValue(hit.file.draft).slice(hit.start, hit.end) === ticket.view.query &&
        exact()
      )
    } catch {
      return false
    }
  }
  function apply(ticket: Jump<T>) {
    const element = props.draftRef.current
    const { hit } = ticket
    if (!element) return
    const display = textareaDisplayValue(hit.file.draft)
    const current = () =>
      scope.current() &&
      ticket.revision === currentRevision.current &&
      held.current === ticket.view &&
      props.file === hit.file &&
      props.draftRef.current === element &&
      inside(element)
    const targetLive = () => {
      try {
        return current() && valid(ticket) && element.value === display && current()
      } catch {
        return false
      }
    }
    if (!targetLive()) return
    if (!focusTextareaSurface(element, display, targetLive)) return
    selectTextareaSurface(
      element,
      display,
      { start: hit.start, end: hit.end },
      () => targetLive() && document.activeElement === element,
    )
  }
  function close(control: HTMLElement) {
    if (!shown || held.current !== shown || !live(control)) return
    const file = props.file,
      element = props.draftRef.current
    props.retireSelection()
    if (held.current !== shown || !live(control)) return
    const clearedRevision = currentRevision.current + 1
    clear()
    if (!file || !element) return
    const current = () =>
      scope.current() &&
      currentRevision.current === clearedRevision &&
      held.current === null &&
      props.file === file &&
      props.draftRef.current === element &&
      inside(element)
    const permitted = () => current() && props.canUse() && scope.permits() && current()
    focusTextareaSurface(element, textareaDisplayValue(file.draft), permitted)
  }
  function jump(hit: DraftHit<T>, control: HTMLButtonElement) {
    if (!shown || !props.files || !result.hits.includes(hit)) return
    const ticket = { revision, view: shown, files: props.files, hit, control }
    if (!valid(ticket)) return
    props.retireSelection()
    if (!valid(ticket)) return
    if (props.file === hit.file) apply(ticket)
    else {
      pending.current = ticket
      if (
        !props.switchTo(
          hit.fileIndex,
          () => pending.current === ticket && valid(ticket) && pending.current === ticket,
        ) &&
        pending.current === ticket
      )
        pending.current = null
    }
  }

  // The parent calls this after publishing the committed active editor reference.
  function afterCommit() {
    const ticket = pending.current,
      focus = pendingFocus.current
    pending.current = null
    pendingFocus.current = null
    if (ticket) {
      apply(ticket)
      return
    }
    if (!focus) return
    const input = queryInput.current
    const exact = () =>
      input !== null &&
      queryInput.current === input &&
      shown === focus.view &&
      held.current === focus.view &&
      props.file === focus.file &&
      props.owner === focus.view.owner &&
      revision === focus.revision &&
      currentRevision.current === focus.revision &&
      scope.id === focus.scopeId &&
      scope.current() &&
      ownsQueryFocus(input, focus.origin)
    if (input && exact())
      invokePositionAction(
        input,
        () => input.focus,
        () => exact() && live(input) && exact(),
      )
  }

  return {
    clear,
    invalidateResults,
    afterCommit,
    content: !open ? (
      <Button
        key={`draft-search-scope-${scope.id}`}
        size="sm"
        variant="secondary"
        className={wrap}
        onClick={(event) => {
          if (held.current !== null || !live(event.currentTarget)) return
          props.retireSelection()
          if (held.current !== null || !live(event.currentTarget)) return
          if (!props.file) return
          const origin = document.activeElement,
            next = { owner: props.owner, query: '', invalid: false }
          publish(next)
          pendingFocus.current = {
            view: next,
            revision: currentRevision.current,
            scopeId: scope.id,
            file: props.file,
            origin,
          }
        }}
      >
        {t('panel.localFile.search.open')}
      </Button>
    ) : (
      <section
        key={`draft-search-scope-${scope.id}`}
        aria-label={t('panel.localFile.search.group')}
        className="grid min-w-0 gap-2 rounded-(--bk-radius) border border-border p-2"
      >
        <label className="grid min-w-0 gap-1">
          {t('panel.localFile.search.query')}
          <input
            ref={queryInput}
            className="min-w-0 rounded-(--bk-radius) border border-border bg-bg p-1"
            value={shown.query}
            maxLength={FIND_LITERAL_LIMIT}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            onChange={(event) => {
              if (
                queryInput.current !== event.currentTarget ||
                held.current !== shown ||
                !live(event.currentTarget)
              )
                return
              props.retireSelection()
              const value = event.currentTarget.value
              if (
                queryInput.current !== event.currentTarget ||
                held.current !== shown ||
                !live(event.currentTarget)
              )
                return
              publish(
                validLiteral(value)
                  ? { ...shown, query: value, invalid: false }
                  : { ...shown, invalid: true },
              )
            }}
            onKeyDown={(event) => {
              if (
                event.key !== 'Escape' ||
                event.nativeEvent.isComposing ||
                held.current !== shown ||
                !live(event.currentTarget)
              )
                return
              event.preventDefault()
              event.stopPropagation()
              close(event.currentTarget)
            }}
          />
        </label>
        <p role="status">
          {shown.invalid
            ? t('panel.localFile.find.invalid')
            : !shown.query
              ? t('panel.localFile.search.hint')
              : result.hits.length === 0
                ? t('panel.localFile.search.noMatches')
                : result.more
                  ? t('panel.localFile.search.more', { count: result.hits.length })
                  : t('panel.localFile.search.count', { count: result.hits.length })}
        </p>
        {result.hits.length > 0 && (
          <ul className="grid max-h-52 min-w-0 gap-1 overflow-auto">
            {result.hits.map((hit) => (
              <li key={`${revision}:${hit.file.id}:${hit.start}`} className="min-w-0">
                <button
                  type="button"
                  className="grid w-full min-w-0 gap-1 rounded-(--bk-radius) border border-border p-1.5 text-start wrap-anywhere hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
                  onClick={(event) => jump(hit, event.currentTarget)}
                >
                  <span>
                    {hit.fileIndex + 1}. <bdi>{hit.file.name}</bdi>
                    {' · '}
                    {t('panel.localFile.search.position', { line: hit.line, column: hit.column })}
                  </span>
                  <span
                    dir="auto"
                    className="font-mono text-xs text-muted whitespace-pre-wrap wrap-anywhere"
                  >
                    {hit.snippet}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className={wrap}
            onClick={(event) => close(event.currentTarget)}
          >
            {t('panel.localFile.search.close')}
          </Button>
        </div>
      </section>
    ),
  }
}
