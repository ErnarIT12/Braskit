import { Button } from '@braskit/ui'
import type { PanelHostApi, PanelWindowLocation } from '@braskit/workbench'
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useSession, useWorkbenchProject } from '../../providers.tsx'
import { textareaDisplayValue } from '../../review-handoff/model.ts'
import { ReviewHandoffContext } from '../../review-handoff/scope.ts'
import {
  FIND_LITERAL_LIMIT,
  findLiteralMatches,
  replaceLiteralMatch,
  sameMatch,
  stepLiteralMatch,
  validLiteral,
  type LiteralMatch,
} from './find-literal.ts'

import { useDraftPosition } from './use-draft-position.tsx'
import { useLineIndent } from './use-line-indent.tsx'
type Draft = { id: number; original: string; draft: string }
type Chosen = { file: Draft; element: HTMLTextAreaElement; match: LiteralMatch }
type View = {
  open: boolean
  query: string
  replacement: string
  chosen: Chosen | null
  feedback: 'invalid' | 'limit' | 'lineBreaks' | 'select' | 'replaced' | 'unchanged' | null
}
const resetView = (): View => ({
  open: false,
  query: '',
  replacement: '',
  chosen: null,
  feedback: null,
})
const selection = (element: HTMLTextAreaElement) => ({
  start: element.selectionStart,
  end: element.selectionEnd,
})

/** Always keyed by the active local file, not by its name or text. */
export function LocalDraftEditor({
  file,
  draftRef,
  afterIndentCommit,
  draftId,
  location,
  visibility,
  sourceLive,
  edit,
  retireReplacement,
  selectionChanged,
}: {
  file: Draft
  draftRef: RefObject<HTMLTextAreaElement | null>
  afterIndentCommit: RefObject<(() => void) | null>
  draftId: string
  location: PanelWindowLocation | undefined
  visibility: PanelHostApi['panelVisibility']
  sourceLive(): boolean
  edit(text: string, displayed?: boolean, permit?: () => boolean): Draft | null
  retireReplacement(): void
  selectionChanged(): void
}) {
  const { t } = useTranslation()
  const client = useSession()
  const project = useWorkbenchProject()
  const broker = useContext(ReviewHandoffContext)
  const root = useRef<HTMLDivElement>(null)
  const queryRef = useRef<HTMLInputElement>(null)
  const replacementRef = useRef<HTMLInputElement>(null)
  const [view, setView] = useState(resetView)
  const held = useRef<View | null>(view)
  const publish = useCallback((next: View) => {
    held.current = next
    setView(next)
  }, [])
  const position = useDraftPosition({
    file,
    root,
    draftRef,
    location,
    visibility,
    sourceLive,
    findOpen: view.open,
    retireSelection: retireReplacement,
    selectionChanged,
  })
  const indent = useLineIndent({
    file,
    root,
    draftRef,
    afterCommit: afterIndentCommit,
    location,
    visibility,
    findOpen: view.open,
    findClosed: () => held.current?.open === false,
    sourceLive,
    retirePosition: () => position.retire(),
    edit,
    selectionChanged: () => {
      selectionChanged()
      position.refresh()
    },
  })
  useLayoutEffect(() => {
    const clear = () => publish(resetView())
    clear()
    const offLink = client.connection.subscribe(clear)
    const offDock = location?.onChange(clear)
    const offProject =
      project !== null && broker
        ? broker.subscribe(() => {
            if (!broker.matches(project, client)) clear()
          })
        : undefined
    return () => {
      held.current = null
      offLink()
      offDock?.()
      offProject?.()
    }
  }, [client, location, project, broker, publish])
  useLayoutEffect(() => {
    if (view.open) queryRef.current?.focus()
  }, [view.open])

  const matches = useMemo(
    () => (view.open ? findLiteralMatches(file.draft, view.query) : []),
    [file.draft, view.open, view.query],
  )
  const chosen = view.chosen?.file === file ? view.chosen : null
  const selectedIndex = chosen ? matches.findIndex((match) => sameMatch(match, chosen.match)) : -1

  function live(control: HTMLElement): HTMLTextAreaElement | null {
    const element = draftRef.current
    const container = root.current
    if (
      held.current !== view ||
      !sourceLive() ||
      !container?.isConnected ||
      container.ownerDocument !== window.document ||
      !control.isConnected ||
      control.ownerDocument !== window.document ||
      !container.contains(control) ||
      !element?.isConnected ||
      element.ownerDocument !== window.document ||
      !container.contains(element) ||
      element.value !== textareaDisplayValue(file.draft) ||
      (project !== null && broker !== null && !broker.matches(project, client))
    )
      return null
    return element
  }

  function open(control: HTMLElement) {
    if (!live(control)) return
    indent.retireFindTransition()
    position.retire()
    retireReplacement()
    if (view.open) queryRef.current?.focus()
    else publish({ ...resetView(), open: true })
  }

  function close(control: HTMLElement) {
    const element = live(control)
    if (!element) return
    indent.retireFindTransition()
    retireReplacement()
    publish(resetView())
    element.focus()
  }

  function changeLiteral(control: HTMLInputElement, key: 'query' | 'replacement') {
    if (!live(control)) return
    retireReplacement()
    const value = control.value
    if (!validLiteral(value)) {
      publish({ ...view, chosen: null, feedback: 'invalid' })
      return
    }
    publish({ ...view, [key]: value, chosen: key === 'query' ? null : view.chosen, feedback: null })
  }

  function literalInputsMatch(): boolean {
    const query = queryRef.current
    const replacement = replacementRef.current
    const container = root.current
    return (
      container !== null &&
      query?.isConnected === true &&
      replacement?.isConnected === true &&
      container.contains(query) &&
      container.contains(replacement) &&
      query.ownerDocument === window.document &&
      replacement.ownerDocument === window.document &&
      query.value === view.query &&
      replacement.value === view.replacement
    )
  }

  function navigate(direction: 1 | -1, control: HTMLElement) {
    const element = live(control)
    if (!element || !view.open) return
    retireReplacement()
    if (!literalInputsMatch()) {
      publish({ ...view, chosen: null, feedback: 'select' })
      return
    }
    const match = stepLiteralMatch(matches, selection(element), direction)
    if (!match) return
    element.focus()
    element.setSelectionRange(match.start, match.end)
    selectionChanged()
    position.refresh()
    const current = held.current
    if (
      !current?.open ||
      current.query !== view.query ||
      current.replacement !== view.replacement ||
      !sourceLive() ||
      draftRef.current !== element ||
      !element.isConnected ||
      element.ownerDocument !== window.document ||
      element.value !== textareaDisplayValue(file.draft) ||
      !literalInputsMatch() ||
      !sameMatch(selection(element), match)
    )
      return
    publish({ ...current, chosen: { file, element, match }, feedback: null })
  }

  function replace(control: HTMLElement) {
    const element = live(control)
    if (!element || !view.open) return
    retireReplacement()
    if (
      !literalInputsMatch() ||
      !chosen ||
      chosen.element !== element ||
      !sameMatch(selection(element), chosen.match)
    ) {
      publish({ ...view, chosen: null, feedback: 'select' })
      return
    }
    const result = replaceLiteralMatch(
      file.draft,
      element.value,
      view.query,
      view.replacement,
      chosen.match,
    )
    if (result.kind !== 'ready') {
      publish({ ...view, feedback: result.kind })
      return
    }
    const changed = result.draft !== file.draft
    publish({ ...view, chosen: null, feedback: changed ? 'replaced' : 'unchanged' })
    if (changed) edit(result.draft)
    element.focus()
  }

  function onSelect(element: HTMLTextAreaElement) {
    selectionChanged()
    position.refresh()
    const current = held.current
    const selected = current?.chosen
    if (
      current &&
      selected &&
      (selected.element !== element || !sameMatch(selection(element), selected.match))
    )
      publish({ ...current, chosen: null, feedback: null })
  }

  return (
    <div
      ref={root}
      className="grid min-w-0 gap-2"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          (event.code === 'KeyF' || event.key.toLowerCase() === 'f')
        ) {
          event.preventDefault()
          event.stopPropagation()
          open(event.currentTarget)
        } else if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          (event.code === 'KeyG' || event.key.toLowerCase() === 'g') &&
          position.open(event.currentTarget)
        ) {
          event.preventDefault()
          event.stopPropagation()
        } else if (event.key === 'Escape' && view.open) {
          event.preventDefault()
          event.stopPropagation()
          close(event.currentTarget)
        } else if (event.key === 'Escape' && position.cancel(event.currentTarget)) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      {view.open ? (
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
              : matches.length === 0
                ? t('panel.localFile.find.noMatches')
                : selectedIndex < 0
                  ? t('panel.localFile.find.count', { count: matches.length })
                  : t('panel.localFile.find.position', {
                      index: selectedIndex + 1,
                      count: matches.length,
                    })}
          </p>
          <div className="flex flex-wrap gap-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
              disabled={!matches.length}
              onClick={(event) => navigate(-1, event.currentTarget)}
            >
              {t('panel.localFile.find.previous')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
              disabled={!matches.length}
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
      )}
      <label htmlFor={draftId}>{t('panel.localFile.draft')}</label>
      <textarea
        key={file.id}
        id={draftId}
        ref={draftRef}
        value={textareaDisplayValue(file.draft)}
        onChange={(event) => {
          const element = event.currentTarget
          if (
            draftRef.current !== element ||
            !element.isConnected ||
            element.ownerDocument !== window.document ||
            !sourceLive()
          )
            return
          const text = element.value
          indent.noteGesture()
          position.retire()
          const current = held.current
          if (current?.chosen || current?.feedback)
            publish({ ...current, chosen: null, feedback: null })
          edit(text, true)
        }}
        onPointerDown={() => {
          indent.noteGesture()
          retireReplacement()
        }}
        onCompositionStart={() => indent.composition(true)}
        onCompositionEnd={() => indent.composition(false)}
        onKeyDown={(event) => {
          indent.noteGesture()
          if (
            [
              'ArrowLeft',
              'ArrowRight',
              'ArrowUp',
              'ArrowDown',
              'Home',
              'End',
              'PageUp',
              'PageDown',
            ].includes(event.key) ||
            ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
          )
            retireReplacement()
        }}
        onFocus={position.refresh}
        onBlur={position.blur}
        onKeyUp={position.refresh}
        onPointerUp={position.refresh}
        onSelect={(event) => {
          indent.noteSelection()
          onSelect(event.currentTarget)
        }}
        rows={10}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        className="min-w-0 resize-y rounded-(--bk-radius) border border-border bg-bg p-2 font-mono text-fg"
      />
      {indent.content}
      {position.content}
    </div>
  )
}
