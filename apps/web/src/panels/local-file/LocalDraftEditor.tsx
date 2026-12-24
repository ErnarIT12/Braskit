import type { PanelHostApi, PanelWindowLocation } from '@braskit/workbench'
import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { textareaDisplayValue } from '../../review-handoff/model.ts'
import {
  findLiteralMatches,
  replaceLiteralMatch,
  sameMatch,
  stepLiteralMatch,
  validLiteral,
} from './find-literal.ts'
import { useDraftPosition } from './use-draft-position.tsx'
import { useLineIndent } from './use-line-indent.tsx'
import {
  focusTextareaSurface,
  matchesTextareaRange,
  readTextareaSurface,
  selectTextareaSurface,
} from './draft-surface.ts'
import type { DraftRange } from './draft-position.ts'
import { LocalLiteralFindControls } from './LocalLiteralFindControls.tsx'
import { useDraftNavigationScope } from './use-draft-navigation-scope.ts'
import { invokePositionAction } from './draft-position-native.ts'
import { ownsQueryFocus, useEditorCommitFocus } from './query-focus.ts'
import { DraftWrapControl, draftWrapClass } from './DraftWrapControl.tsx'
import { resetView, type Draft, type View, type PendingFindFocus } from './find-view.ts'
/** Always keyed by the active local file, not by its name or text. */
export function LocalDraftEditor({
  file,
  draftRef,
  afterEditorCommit,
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
  afterEditorCommit: RefObject<(() => void) | null>
  draftId: string
  location: PanelWindowLocation | undefined
  visibility: PanelHostApi['panelVisibility']
  sourceLive(): boolean
  edit(text: string, displayed?: boolean, permit?: () => boolean): Draft | null
  retireReplacement(): void
  selectionChanged(): void
}) {
  const root = useRef<HTMLDivElement>(null)
  const queryRef = useRef<HTMLInputElement>(null)
  const replacementRef = useRef<HTMLInputElement>(null)
  const [view, setView] = useState(resetView)
  const [wrapLongLines, setWrapLongLines] = useState(true)
  const held = useRef<View | null>(view)
  const publish = useCallback((next: View) => {
    held.current = next
    setView(next)
  }, [])
  const intent = useRef<object>({})
  const pendingFocus = useRef<PendingFindFocus | null>(null)
  const afterIndentCommit = useRef<(() => void) | null>(null)
  const publishIntent = useCallback(
    (next: View) => {
      pendingFocus.current = null
      intent.current = {}
      publish(next)
    },
    [publish],
  )
  const retireScope = useCallback(() => publishIntent(resetView()), [publishIntent])
  const scope = useDraftNavigationScope(location, visibility, retireScope)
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
  useEditorCommitFocus({
    pending: pendingFocus,
    indentCommit: afterIndentCommit,
    editorCommit: afterEditorCommit,
    attempt(item) {
      const input = queryRef.current
      const exact = () =>
        input !== null &&
        queryRef.current === input &&
        item.view === view &&
        held.current === view &&
        view.open &&
        item.intent === intent.current &&
        item.scopeId === scope.id &&
        item.file === file &&
        scope.current() &&
        ownsQueryFocus(input, item.origin)
      if (!exact()) return 'consumed'
      if (!input || !live(input, view)) return 'defer'
      if (exact()) focusQuery(view, item.origin)
      return 'consumed'
    },
  })
  const matches = useMemo(
    () => (view.open ? findLiteralMatches(file.draft, view.query) : []),
    [file.draft, view.open, view.query],
  )
  const chosen = view.chosen?.file === file ? view.chosen : null
  const selectedIndex = chosen ? matches.findIndex((match) => sameMatch(match, chosen.match)) : -1
  function live(control: HTMLElement, expected = view): HTMLTextAreaElement | null {
    const element = draftRef.current,
      container = root.current
    const exact = () =>
      scope.current() &&
      held.current === expected &&
      draftRef.current === element &&
      root.current === container &&
      container?.isConnected === true &&
      container.ownerDocument === window.document &&
      control.isConnected &&
      control.ownerDocument === window.document &&
      container.contains(control) &&
      !control.closest('[hidden]') &&
      !control.matches(':disabled') &&
      element?.isConnected === true &&
      element.ownerDocument === window.document &&
      container.contains(element) &&
      !element.closest('[hidden]')
    if (!element || !exact()) return null
    try {
      if (!sourceLive() || element.value !== textareaDisplayValue(file.draft) || !scope.permits())
        return null
    } catch {
      return null
    }
    return exact() ? element : null
  }
  function focusQuery(expected: View, origin: Element | null = document.activeElement) {
    const input = queryRef.current,
      before = intent.current
    if (!input) return
    const permitted = () =>
      live(input, expected) !== null &&
      queryRef.current === input &&
      intent.current === before &&
      scope.current() &&
      ownsQueryFocus(input, origin)
    invokePositionAction(input, () => input.focus, permitted)
  }
  function open(control: HTMLElement) {
    const element = live(control)
    if (!element) return
    indent.retireFindTransition()
    position.retire()
    retireReplacement()
    if (live(control) !== element) return
    if (view.open) focusQuery(view)
    else {
      const origin = document.activeElement,
        next = { ...resetView(), open: true }
      publishIntent(next)
      pendingFocus.current = { view: next, intent: intent.current, scopeId: scope.id, file, origin }
    }
  }
  function close(control: HTMLElement) {
    const element = live(control)
    if (!element) return
    indent.retireFindTransition()
    retireReplacement()
    if (live(control) !== element) return
    const next = resetView()
    publishIntent(next)
    focusTextareaSurface(
      element,
      textareaDisplayValue(file.draft),
      () => live(element, next) === element,
    )
  }
  function changeLiteral(control: HTMLInputElement, key: 'query' | 'replacement') {
    const element = live(control),
      input = key === 'query' ? queryRef : replacementRef
    if (!element || input.current !== control) return
    retireReplacement()
    if (live(control) !== element || input.current !== control) return
    const value = control.value
    if (live(control) !== element || input.current !== control) return
    if (!validLiteral(value)) {
      publishIntent({ ...view, chosen: null, feedback: 'invalid' })
      return
    }
    publishIntent({
      ...view,
      [key]: value,
      chosen: key === 'query' ? null : view.chosen,
      feedback: null,
    })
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
  function selectionLive(
    control: HTMLElement,
    element: HTMLTextAreaElement,
    expected: View,
    display: string,
    range: DraftRange,
  ): boolean {
    try {
      const exactSelection = () =>
        literalInputsMatch() && matchesTextareaRange(element, display, range)
      return (
        live(control, expected) === element &&
        exactSelection() &&
        live(control, expected) === element &&
        exactSelection() &&
        held.current === expected &&
        draftRef.current === element &&
        scope.current()
      )
    } catch {
      return false
    }
  }
  function navigate(direction: 1 | -1, control: HTMLElement) {
    const element = live(control)
    if (!element || !view.open) return
    const before = intent.current
    retireReplacement()
    if (live(control) !== element) return
    if (!literalInputsMatch()) {
      if (live(control) === element) publish({ ...view, chosen: null, feedback: 'select' })
      return
    }
    const display = textareaDisplayValue(file.draft)
    const reading = readTextareaSurface(element, display)
    if (!reading) return
    const match = stepLiteralMatch(matches, reading.range, direction)
    if (!match) return
    const allowed = () =>
      intent.current === before &&
      selectionLive(control, element, view, display, reading.range) &&
      intent.current === before &&
      scope.current()
    if (!focusTextareaSurface(element, display, allowed)) return
    if (
      !selectTextareaSurface(
        element,
        display,
        match,
        () => allowed() && document.activeElement === element,
      )
    )
      return
    const current = held.current
    if (
      !current?.open ||
      current.query !== view.query ||
      current.replacement !== view.replacement ||
      !selectionLive(element, element, current, display, match) ||
      document.activeElement !== element ||
      intent.current !== before ||
      !scope.current()
    )
      return
    selectionChanged()
    position.refresh()
    const next = held.current
    if (
      !next?.open ||
      next.query !== view.query ||
      next.replacement !== view.replacement ||
      !selectionLive(element, element, next, display, match) ||
      intent.current !== before ||
      !scope.current()
    )
      return
    publish({ ...next, chosen: { file, element, match }, feedback: null })
  }
  function replace(control: HTMLElement) {
    const element = live(control)
    if (!element || !view.open) return
    retireReplacement()
    if (live(control) !== element) return
    const display = textareaDisplayValue(file.draft)
    const reading = readTextareaSurface(element, display)
    const target = chosen
    if (
      !literalInputsMatch() ||
      !reading ||
      !target ||
      target.element !== element ||
      !sameMatch(reading.range, target.match)
    ) {
      if (live(control) === element) publish({ ...view, chosen: null, feedback: 'select' })
      return
    }
    const allowed = () => selectionLive(control, element, view, display, target.match)
    if (!allowed()) return
    const result = replaceLiteralMatch(
      file.draft,
      reading.display,
      view.query,
      view.replacement,
      target.match,
    )
    if (!allowed()) return
    if (result.kind !== 'ready') {
      publish({ ...view, feedback: result.kind })
      return
    }
    if (!focusTextareaSurface(element, display, allowed) || !allowed()) return
    const changed = result.draft !== file.draft
    if (changed && !edit(result.draft, false, allowed)) return
    if (held.current === view)
      publish({ ...view, chosen: null, feedback: changed ? 'replaced' : 'unchanged' })
  }
  function onSelect(element: HTMLTextAreaElement) {
    if (
      draftRef.current !== element ||
      !element.isConnected ||
      element.ownerDocument !== window.document
    )
      return
    selectionChanged()
    position.refresh()
    const current = held.current
    const selected = current?.chosen
    if (
      current &&
      selected &&
      (selected.element !== element ||
        !matchesTextareaRange(
          element,
          textareaDisplayValue(selected.file.draft),
          selected.match,
        )) &&
      held.current === current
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
      <LocalLiteralFindControls
        key={`find-scope-${scope.id}`}
        view={view}
        selectedIndex={selectedIndex}
        matchCount={matches.length}
        queryRef={queryRef}
        replacementRef={replacementRef}
        open={open}
        close={close}
        changeLiteral={changeLiteral}
        navigate={navigate}
        replace={replace}
      />
      <DraftWrapControl
        key={`wrap-scope-${scope.id}`}
        draftId={draftId}
        wrap={wrapLongLines}
        change={(control) => {
          const next = control.checked
          if (live(control)) setWrapLongLines(next)
        }}
      />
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
        wrap={wrapLongLines ? 'soft' : 'off'}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        className={draftWrapClass(wrapLongLines)}
      />
      {indent.content}
      {position.content}
    </div>
  )
}
