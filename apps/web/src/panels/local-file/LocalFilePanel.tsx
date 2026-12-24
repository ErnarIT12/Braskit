import { definePanel, type PanelHostApi } from '@braskit/workbench'
import { FileTextIcon } from 'lucide-react'
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import {
  diffReview as diffText,
  reviewComparisonFits as textFits,
} from '../agent/compare-review.ts'
import { requestDraftDownload } from './download-draft.ts'
import type { LocalFileBatch } from './read-text.ts'
import { beginLocalFileImport } from './local-file-import.ts'
import { useSelectedFileCatalog } from './useSelectedFileCatalog.tsx'
import { draftOpenBudget } from './selected-file-catalog.ts'
import { useReviewHandoffPreview } from '../../review-handoff/preview.tsx'
import { LocalDraftEditor } from './LocalDraftEditor.tsx'
import { LocalFileActions } from './LocalFileActions.tsx'
import { DraftDiff } from './DraftDiff.tsx'
import { mergeDisplayedEdit } from './displayed-edit.ts'
import { useOpenDraftSearch } from './OpenDraftSearch.tsx'
import { permitsLocalDraft, type LocalFile, type State } from './local-draft-state.ts'
import { useDraftGuard } from './useDraftGuard.ts'
import { useReplacementTarget } from './useReplacementTarget.tsx'
import { useCodingModes } from './useCodingModes.tsx'
function LocalFilePanel({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const session = useSession()
  const connection = useConnection()
  const project = useWorkbenchProject()
  const location = api.windowLocation
  const owner = useMemo(() => ({}), [session, connection, project, location])
  const [poppedOut, setPoppedOut] = useState(() => location?.isPoppedOut() ?? true)
  const [state, setState] = useState<State | null>(null)
  const root = useRef<HTMLElement>(null)
  const active = useRef<LocalFileBatch | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const draftRef = useRef<HTMLTextAreaElement>(null)
  const focusAfterClose = useRef<number | null>(null)
  const nextFileId = useRef(0)
  const downloadable = useRef<LocalFile | null>(null)
  const picker = useRef<object | null>(null)
  const inputId = useId()
  const switchId = useId()
  const draftId = useId()
  const infoId = useId()
  const available = location !== undefined && !poppedOut
  const view = available && state?.owner === owner ? state : null
  const file = view?.files[view.index] ?? null
  const loading = view?.status === 'loading'
  const {
    retire: retireHandoff,
    selectionChanged,
    action: handoffAction,
    details: handoffDetails,
  } = useReviewHandoffPreview({
    origin: 'localFile',
    location,
    draftRef,
    source: !loading ? file : null,
    sourceLive: () => file !== null && downloadable.current === file && !active.current,
  })
  const exactDraft = (expected: LocalFile) =>
    downloadable.current === expected && !loading && !active.current && !picker.current
  const sourceLive = (expected: LocalFile) =>
    permitsLocalDraft(() => exactDraft(expected), location, connection, session)
  const replacement = useReplacementTarget({
    source: !loading ? file : null,
    ordinal: (view?.index ?? 0) + 1,
    sourceLive,
    root,
    draftRef,
    location,
    replace: commitDraft,
    retireForward: retireHandoff,
  })
  const { disarm, retire: retireReplacement } = replacement
  const coding = useCodingModes({
    available: file !== null && !loading,
    root,
    draftRef,
    location,
    createTarget: replacement.createPrivate,
  })
  const retireCoding = coding.retire
  const disarmSelection = useCallback(() => {
    retireCoding()
    disarm()
  }, [retireCoding, disarm])
  const {
    clear: clearSearch,
    invalidateResults: invalidateSearchResults,
    afterCommit: selectSearchHit,
    content: search,
  } = useOpenDraftSearch({
    owner,
    root,
    draftRef,
    location,
    files: view?.files,
    file,
    canUse: () => file !== null && sourceLive(file),
    switchTo: (index) => {
      if (!view) return
      retireCoding()
      retireReplacement()
      downloadable.current = null
      setState({ ...view, index, diff: null, status: 'idle' })
    },
    retireSelection: () => {
      disarmSelection()
      retireHandoff()
    },
  })
  const { release: releasePendingEdit, hold: holdDraft } = useDraftGuard(state, view?.files)
  const cancel = useCallback(() => {
    const read = active.current
    active.current = null
    read?.cancel()
  }, [])
  const finishCatalogPicker = useCallback((token: object) => {
    if (picker.current !== token) return false
    picker.current = null
    return true
  }, [])
  function canUseCatalog() {
    return (
      !loading &&
      !active.current &&
      !picker.current &&
      (file ? downloadable.current === file : downloadable.current === null) &&
      location?.isPoppedOut() === false &&
      connection === session.connection.getState()
    )
  }
  function beginCatalogPicker() {
    if (!canUseCatalog()) return null
    retireCoding()
    retireReplacement()
    retireHandoff()
    if (!canUseCatalog()) return null
    const token = {}
    picker.current = token
    return token
  }
  const catalog = useSelectedFileCatalog({
    owner,
    draftRevision: view,
    root,
    location,
    visibility: api.panelVisibility,
    blocked: loading,
    budget: draftOpenBudget(view?.files),
    canUse: canUseCatalog,
    beginPicker: beginCatalogPicker,
    finishPicker: finishCatalogPicker,
    open: openCatalogFile,
  })
  const clearCatalog = catalog.clear
  const clear = useCallback(() => {
    downloadable.current = null
    picker.current = null
    clearCatalog()
    clearSearch()
    retireCoding()
    retireReplacement()
    retireHandoff()
    focusAfterClose.current = null
    cancel()
    releasePendingEdit()
    setState(null)
  }, [
    cancel,
    clearCatalog,
    clearSearch,
    retireCoding,
    retireReplacement,
    retireHandoff,
    releasePendingEdit,
  ])
  useLayoutEffect(() => {
    clear()
    return cancel
  }, [owner, clear, cancel])
  // A reconnect and restoration can occur before React commits a different connection.
  useLayoutEffect(() => session.connection.subscribe(clear), [session, clear])
  useLayoutEffect(() => {
    if (!location) return
    const update = (outside: boolean) => {
      // Invalidate even if a popout and a return are batched in a single render.
      if (outside) clear()
      setPoppedOut(outside)
    }
    const dispose = location.onChange(update)
    update(location.isPoppedOut())
    return dispose
  }, [location, clear])
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    const resetPicker = () => {
      if (picker.current === owner) picker.current = null
    }
    input.addEventListener('cancel', resetPicker)
    return () => input.removeEventListener('cancel', resetPicker)
  }, [available, owner])
  useLayoutEffect(() => {
    downloadable.current = loading ? null : file
    selectSearchHit()
    return () => {
      downloadable.current = null
    }
  })
  const fileId = file?.id
  useLayoutEffect(() => {
    const target = focusAfterClose.current
    focusAfterClose.current = null
    if (target !== null && target === fileId) draftRef.current?.focus()
  }, [fileId, owner])
  function prepareRead(guard: () => boolean) {
    invalidateSearchResults()
    retireCoding()
    retireReplacement()
    retireHandoff()
    if (!guard()) return false
    cancel()
    downloadable.current = null
    return true
  }
  function openCatalogFile(selected: File, permits: () => boolean) {
    if (!canUseCatalog() || !permits()) return null
    return beginLocalFileImport({
      chosen: [selected],
      owner,
      previous: view,
      active,
      nextFileId,
      setState,
      permits,
      prepare: () => prepareRead(() => canUseCatalog() && permits()),
    })
  }
  function choose(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const chosen = input.files
    const requested = picker.current
    if (requested === owner) picker.current = null
    const permits = () =>
      input === inputRef.current &&
      input.ownerDocument.defaultView === window &&
      location?.isPoppedOut() === false &&
      connection === session.connection.getState()
    const draftLive = () =>
      (file === null || loading || downloadable.current === file) && picker.current === null
    if (!chosen?.length || requested !== owner || !permits() || !draftLive()) {
      input.value = ''
      return
    }
    beginLocalFileImport({
      chosen,
      owner,
      previous: view,
      active,
      nextFileId,
      setState,
      permits,
      prepare: () => prepareRead(() => permits() && draftLive()),
      resetInput: () => {
        input.value = ''
      },
    })
  }
  function commitDraft(expected: LocalFile, draft: string): LocalFile | null {
    if (!view || file !== expected || !sourceLive(expected)) return null
    invalidateSearchResults()
    retireHandoff()
    if (!sourceLive(expected)) return null
    if (!textFits(draft) || draft.includes('\0')) {
      setState({ ...view, diff: null, status: 'draftLimit' })
      return null
    }
    // The synchronous hold makes this edit visible to a same-turn project switch.
    if (draft !== expected.draft) holdDraft()
    if (!exactDraft(expected)) {
      releasePendingEdit()
      return null
    }
    downloadable.current = null
    const changed = { ...expected, draft }
    setState({
      ...view,
      files: view.files.map((f, i) => (i === view.index ? changed : f)),
      diff: null,
      status: 'idle',
    })
    return changed
  }
  function edit(text: string, displayed = false): void {
    if (!view || !file || !sourceLive(file)) return
    retireCoding()
    retireReplacement()
    if (!sourceLive(file)) return
    const result = displayed
      ? mergeDisplayedEdit(file.original, file.draft, text)
      : { kind: 'ready' as const, draft: text }
    if (result.kind === 'ready') commitDraft(file, result.draft)
    else {
      invalidateSearchResults()
      retireHandoff()
      if (sourceLive(file)) setState({ ...view, diff: null, status: result.kind })
    }
  }
  function download(button: HTMLButtonElement): void {
    if (
      !view ||
      !file ||
      downloadable.current !== file ||
      active.current ||
      !button.isConnected ||
      button.ownerDocument.defaultView !== window ||
      !location ||
      location.isPoppedOut() ||
      connection !== session.connection.getState()
    )
      return
    if (!requestDraftDownload(file.draft)) setState({ ...view, status: 'downloadFailed' })
    else if (view.status === 'downloadFailed') setState({ ...view, status: 'idle' })
  }
  function closeFile(): void {
    if (!view || !file || loading || downloadable.current !== file) return
    invalidateSearchResults()
    retireCoding()
    retireReplacement()
    retireHandoff()
    downloadable.current = null
    const files = view.files.filter((_, i) => i !== view.index)
    if (!files.length) {
      clear()
      inputRef.current?.focus()
      return
    }
    const index = Math.min(view.index, files.length - 1)
    focusAfterClose.current = files[index]?.id ?? null
    setState({
      ...view,
      files,
      index,
      diff: null,
      status: 'idle',
    })
  }
  return (
    <section
      ref={root}
      aria-label={t('panel.localFile.title')}
      className="h-full space-y-3 overflow-auto p-3 text-sm wrap-anywhere"
      data-testid="panel-local-file"
    >
      {available ? (
        <>
          <p id={infoId} className="text-muted">
            {t('panel.localFile.disclosure')}
          </p>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={inputId}>{t('panel.localFile.choose')}</label>
            <input
              ref={inputRef}
              id={inputId}
              type="file"
              multiple
              onClick={(event) => {
                if (picker.current && picker.current !== owner) {
                  event.preventDefault()
                  return
                }
                retireCoding()
                retireReplacement()
                picker.current = owner
              }}
              aria-describedby={infoId}
              className="min-w-0 max-w-full"
              onChange={choose}
            />
          </div>
          {catalog.content}
          {loading && <p role="status">{t('panel.localFile.loading')}</p>}
          {view && view.status !== 'idle' && view.status !== 'loading' && (
            <p role="alert" className="text-error">
              {t(`panel.localFile.error.${view.status}`)}
            </p>
          )}
          {file && !loading && (
            <>
              {view && view.files.length > 1 && (
                <div className="grid min-w-0 gap-1">
                  <label htmlFor={switchId}>{t('panel.localFile.openFiles')}</label>
                  <select
                    id={switchId}
                    value={file.id}
                    className="max-w-full rounded-(--bk-radius) border border-border bg-bg p-1 text-fg"
                    onChange={(event) => {
                      const next = event.currentTarget.selectedIndex
                      if (
                        downloadable.current === file &&
                        view.files[next] &&
                        view.index !== next
                      ) {
                        invalidateSearchResults()
                        retireCoding()
                        retireReplacement()
                        retireHandoff()
                        downloadable.current = null
                        setState({ ...view, index: next, diff: null, status: 'idle' })
                      }
                    }}
                  >
                    {view.files.map((f, i) => (
                      <option key={f.id} value={f.id} dir="auto">
                        {i + 1}. {f.name}
                        {f.draft !== f.original ? ' · ' + t('panel.localFile.modified') : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {search}
              <p data-testid="local-file-name" dir="auto">
                {file.name}
              </p>
              <LocalDraftEditor
                key={file.id}
                file={file}
                draftRef={draftRef}
                draftId={draftId}
                location={location}
                visibility={api.panelVisibility}
                sourceLive={() => sourceLive(file)}
                edit={edit}
                retireReplacement={disarmSelection}
                selectionChanged={() => {
                  replacement.selectionChanged()
                  coding.selectionChanged()
                  selectionChanged()
                }}
              />
            </>
          )}
          {view && (
            <LocalFileActions
              view={view}
              file={file}
              loading={loading}
              extras={
                <>
                  {handoffAction}
                  {replacement.controls}
                  {coding.controls}
                </>
              }
              compare={() => {
                if (!file || downloadable.current !== file) return
                setState({ ...view, diff: diffText(file.original, file.draft), status: 'idle' })
              }}
              download={download}
              reset={() => file && edit(file.original)}
              closeFile={closeFile}
              clear={() => {
                clear()
                inputRef.current?.focus()
              }}
            />
          )}
          {handoffDetails}
          {replacement.feedback}
          {coding.content}
          {view?.diff && file && (
            <DraftDiff lines={view.diff} rawChanged={file.original !== file.draft} />
          )}
        </>
      ) : (
        <p role="status">{t('panel.localFile.dockedOnly')}</p>
      )}
    </section>
  )
}
export const localFilePanel = definePanel({
  type: 'local-file',
  title: (t) => t('panel.localFile.title'),
  icon: FileTextIcon,
  component: LocalFilePanel,
  params: z.strictObject({}),
})
