import { definePanel, type PanelHostApi } from '@braskit/workbench'
import { FileTextIcon } from 'lucide-react'
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useConnection, useSession, useWorkbenchProject } from '../../providers.tsx'
import {
  diffReview as diffText,
  reviewComparisonFits as textFits,
} from '../agent/compare-review.ts'
import { requestDraftDownload } from './download-draft.ts'
import type { LocalFileBatch } from './read-text.ts'
import {
  beginLocalFileImport,
  prepareLocalImport,
  releaseImportPreflight,
  releaseImportPublication,
  reserveCatalogPicker,
  type ImportPublication,
} from './local-file-import.ts'
import { useSelectedFileCatalog } from './useSelectedFileCatalog.tsx'
import { draftOpenBudget } from './selected-file-catalog.ts'
import { useReviewHandoffPreview } from '../../review-handoff/preview.tsx'
import { LocalDraftEditor } from './LocalDraftEditor.tsx'
import { LocalFileActions, OpenFileSelector } from './LocalFileActions.tsx'
import { LocalFilePicker } from './LocalFilePicker.tsx'
import { useNewTextDraft } from './useNewTextDraft.tsx'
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
  const publication = useRef<ImportPublication | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const draftRef = useRef<HTMLTextAreaElement>(null)
  const afterEditorCommit = useRef<(() => void) | null>(null)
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
    sourceLive: () =>
      file !== null && downloadable.current === file && !active.current && !picker.current,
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
    visibility: api.panelVisibility,
    files: view?.files,
    file,
    canUse: () => file !== null && sourceLive(file),
    switchTo: (index, permit) => {
      if (!view || !file || !view.files[index] || !permit()) return false
      retireCoding()
      retireReplacement()
      if (!permit() || !exactDraft(file)) return false
      downloadable.current = null
      setState({ ...view, index, diff: null, status: 'idle' })
      return true
    },
    retireSelection: () => {
      disarmSelection()
      retireHandoff()
    },
  })
  function retireSource() {
    invalidateSearchResults()
    retireCoding()
    retireReplacement()
    retireHandoff()
  }
  const newDraft = useNewTextDraft({
    owner,
    view,
    file,
    root,
    draftRef,
    picker,
    active,
    downloadable,
    nextFileId,
    setState,
    location,
    visibility: api.panelVisibility,
    retireSource,
  })
  const { release: releasePendingEdit, hold: holdDraft } = useDraftGuard(state, view?.files)
  const cancel = useCallback(() => {
    const read = active.current
    active.current = null
    publication.current = null
    read?.cancel()
  }, [])
  const finishCatalogPicker = useCallback((token: object) => {
    if (picker.current !== token) return false
    picker.current = null
    return true
  }, [])
  const exactCatalog = (token: object | null) =>
    !loading &&
    !active.current &&
    picker.current === token &&
    (file ? downloadable.current === file : downloadable.current === null)
  function canUseCatalog(token: object | null = null) {
    return (
      exactCatalog(token) &&
      location?.isPoppedOut() === false &&
      connection === session.connection.getState() &&
      exactCatalog(token)
    )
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
    beginPicker: () =>
      reserveCatalogPicker(picker, exactCatalog, canUseCatalog, () => {
        retireCoding()
        retireReplacement()
        retireHandoff()
      }),
    finishPicker: finishCatalogPicker,
    open: openCatalogFile,
  })
  const clearCatalog = catalog.clear
  const clear = useCallback(() => {
    newDraft.retire()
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
    newDraft.retire,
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
    releaseImportPublication(publication, active, state)
    downloadable.current = loading ? null : file
    selectSearchHit()
    afterEditorCommit.current?.()
    newDraft.afterCommit()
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
    return prepareLocalImport(retireSource, guard, cancel, downloadable)
  }
  function openCatalogFile(selected: File, permits: () => boolean) {
    if (!exactCatalog(null)) return null
    const token = {},
      preflight = { picker, token }
    picker.current = token
    try {
      const ready = () => canUseCatalog(token) && permits() && exactCatalog(token)
      if (!ready()) return null
      return beginLocalFileImport({
        chosen: [selected],
        owner,
        previous: view,
        active,
        nextFileId,
        setState,
        permits,
        preflight,
        publication,
        prepare: () => prepareRead(ready),
      })
    } finally {
      releaseImportPreflight(preflight)
    }
  }
  function commitDraft(
    expected: LocalFile,
    draft: string,
    permit: () => boolean = () => true,
  ): LocalFile | null {
    if (!view || file !== expected || !sourceLive(expected) || !permit()) return null
    invalidateSearchResults()
    retireHandoff()
    if (!sourceLive(expected) || !permit()) return null
    if (!textFits(draft) || draft.includes('\0')) {
      setState({ ...view, diff: null, status: 'draftLimit' })
      return null
    }
    // The synchronous hold makes this edit visible to a same-turn project switch.
    if (!permit() || !exactDraft(expected)) return null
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
  function edit(
    text: string,
    displayed = false,
    permit: () => boolean = () => true,
  ): LocalFile | null {
    if (!view || !file || !sourceLive(file) || !permit()) return null
    retireCoding()
    retireReplacement()
    if (!sourceLive(file) || !permit()) return null
    const result = displayed
      ? mergeDisplayedEdit(file.original, file.draft, text)
      : { kind: 'ready' as const, draft: text }
    if (result.kind === 'ready') return commitDraft(file, result.draft, permit)
    invalidateSearchResults()
    retireHandoff()
    if (sourceLive(file) && permit() && exactDraft(file))
      setState({ ...view, diff: null, status: result.kind })
    return null
  }
  function download(button: HTMLButtonElement): void {
    if (
      !view ||
      !file ||
      !exactDraft(file) ||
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
    if (!view || !file || !exactDraft(file)) return
    retireSource()
    if (!exactDraft(file)) return
    downloadable.current = null
    const files = view.files.filter((_, i) => i !== view.index)
    if (!files.length) {
      if (file.untitled) {
        clearSearch()
        setState(null)
      } else clear()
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
          <LocalFilePicker
            inputId={inputId}
            infoId={infoId}
            inputRef={inputRef}
            owner={owner}
            picker={picker}
            active={active}
            publication={publication}
            downloadable={downloadable}
            nextFileId={nextFileId}
            session={session}
            connection={connection}
            location={location}
            view={view}
            file={file}
            loading={loading}
            setState={setState}
            prepareRead={prepareRead}
            retire={() => {
              retireCoding()
              retireReplacement()
            }}
          />
          {newDraft.content}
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
                <OpenFileSelector
                  id={switchId}
                  files={view.files}
                  file={file}
                  choose={(next) => {
                    if (exactDraft(file) && view.files[next] && view.index !== next) {
                      retireSource()
                      if (!exactDraft(file)) return
                      downloadable.current = null
                      setState({ ...view, index: next, diff: null, status: 'idle' })
                    }
                  }}
                />
              )}
              {search}
              <p data-testid="local-file-name" dir="auto">
                {file.name}
              </p>
              {file.untitled && <p className="text-muted">{t('panel.localFile.untitled.badge')}</p>}
              <LocalDraftEditor
                key={file.id}
                file={file}
                draftRef={draftRef}
                afterEditorCommit={afterEditorCommit}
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
                if (!file || !exactDraft(file)) return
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
            <DraftDiff
              lines={view.diff}
              rawChanged={file.original !== file.draft}
              untitled={file.untitled === true}
            />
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
