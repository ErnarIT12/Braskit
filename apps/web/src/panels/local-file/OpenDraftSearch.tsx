import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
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
import { FIND_LITERAL_LIMIT, validLiteral } from './find-literal.ts'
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
  files: readonly T[] | undefined
  file: T | null
  canUse(): boolean
  switchTo(index: number): void
  retireSelection(): void
}) {
  const { t } = useTranslation()
  const client = useSession()
  const project = useWorkbenchProject()
  const broker = useContext(ReviewHandoffContext)
  const [view, setView] = useState<View | null>(null)
  const held = useRef<View | null>(null)
  const pending = useRef<Jump<T> | null>(null)
  const queryInput = useRef<HTMLInputElement>(null)
  const [revision, setRevision] = useState(0)
  const currentRevision = useRef(0)
  // Revoke both captured callbacks and their DOM targets on unrelated editor changes.
  // A deliberate result jump keeps its lease through exactly its own index transition.
  const invalidateResults = useCallback(() => {
    pending.current = null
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
      root.contains(element)
    )
  }
  function live(control: HTMLElement | null): boolean {
    return (
      revision === currentRevision.current &&
      inside(control) &&
      props.location?.isPoppedOut() === false &&
      props.canUse() &&
      (project === null || !broker || broker.matches(project, client))
    )
  }
  function valid(ticket: Jump<T>) {
    const input = queryInput.current
    const { hit } = ticket
    return (
      live(ticket.control) &&
      ticket.revision === revision &&
      shown === ticket.view &&
      held.current === ticket.view &&
      ticket.view.owner === props.owner &&
      !ticket.view.invalid &&
      inside(input) &&
      input?.value === ticket.view.query &&
      props.files === ticket.files &&
      ticket.files[hit.fileIndex] === hit.file &&
      textareaDisplayValue(hit.file.draft).slice(hit.start, hit.end) === ticket.view.query
    )
  }
  function apply(ticket: Jump<T>) {
    const element = props.draftRef.current
    const { hit } = ticket
    const targetLive = () =>
      valid(ticket) &&
      props.file === hit.file &&
      inside(element) &&
      props.draftRef.current === element &&
      element?.value === textareaDisplayValue(hit.file.draft)
    if (!element || !targetLive()) return
    element.focus()
    if (!targetLive()) return
    element.setSelectionRange(hit.start, hit.end)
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
      props.switchTo(hit.fileIndex)
    }
  }

  // The parent calls this after publishing the committed active editor reference.
  function afterCommit() {
    const ticket = pending.current
    pending.current = null
    if (ticket) apply(ticket)
  }

  useLayoutEffect(() => {
    // The owner already subscribes its clear() to connection and docking changes.
    if (!broker || project === null) return
    return broker.subscribe(() => {
      if (!broker.matches(project, client)) clear()
    })
  }, [broker, project, client, clear])

  useLayoutEffect(() => {
    if (open) queryInput.current?.focus()
  }, [open])

  return {
    clear,
    invalidateResults,
    afterCommit,
    content: !open ? (
      <Button
        size="sm"
        variant="secondary"
        className={wrap}
        onClick={(event) => {
          if (held.current !== null || !live(event.currentTarget)) return
          props.retireSelection()
          publish({ owner: props.owner, query: '', invalid: false })
        }}
      >
        {t('panel.localFile.search.open')}
      </Button>
    ) : (
      <section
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
              if (held.current !== shown || !live(event.currentTarget)) return
              props.retireSelection()
              const value = event.currentTarget.value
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
              props.retireSelection()
              clear()
              props.draftRef.current?.focus()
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
            onClick={(event) => {
              if (held.current !== shown || !live(event.currentTarget)) return
              props.retireSelection()
              clear()
              props.draftRef.current?.focus()
            }}
          >
            {t('panel.localFile.search.close')}
          </Button>
        </div>
      </section>
    ),
  }
}
