import type { ClientSession, ConnectionState } from '@braskit/client-core'
import type { PanelWindowLocation } from '@braskit/workbench'
import {
  useLayoutEffect,
  type ChangeEvent,
  type Dispatch,
  type MouseEvent,
  type RefObject,
  type SetStateAction,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { LocalFile, State } from './local-draft-state.ts'
import {
  beginLocalFileImport,
  releaseImportPreflight,
  type ImportPublication,
} from './local-file-import.ts'
import type { LocalFileBatch } from './read-text.ts'

/** The existing eager browser picker, sharing its single reservation with the catalog and New. */
export function LocalFilePicker(props: {
  inputId: string
  infoId: string
  inputRef: RefObject<HTMLInputElement | null>
  owner: object
  picker: RefObject<object | null>
  active: RefObject<LocalFileBatch | null>
  publication: RefObject<ImportPublication | null>
  downloadable: RefObject<LocalFile | null>
  nextFileId: RefObject<number>
  session: ClientSession
  connection: ConnectionState
  location: PanelWindowLocation | undefined
  view: State | null
  file: LocalFile | null
  loading: boolean
  setState: Dispatch<SetStateAction<State | null>>
  prepareRead(guard: () => boolean): boolean
  retire(): void
}) {
  const { t } = useTranslation()
  const {
    inputRef,
    owner,
    picker,
    location,
    connection,
    session,
    view,
    file,
    loading,
    active,
    downloadable,
    nextFileId,
    setState,
  } = props
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    const resetPicker = () => {
      if (picker.current === owner) picker.current = null
    }
    input.addEventListener('cancel', resetPicker)
    return () => input.removeEventListener('cancel', resetPicker)
  }, [inputRef, owner, picker])
  function permits(input: HTMLInputElement) {
    return (
      input === inputRef.current &&
      input.ownerDocument.defaultView === window &&
      location?.isPoppedOut() === false &&
      connection === session.connection.getState()
    )
  }
  function begin(event: MouseEvent<HTMLInputElement>) {
    if (picker.current && picker.current !== owner) {
      event.preventDefault()
      return
    }
    // Reserve before retiring agents: a reentrant New action cannot steal the picker.
    picker.current = owner
    try {
      props.retire()
      if (picker.current === owner && permits(event.currentTarget) && picker.current === owner)
        return
    } catch {
      /* Retired picker. */
    }
    if (picker.current === owner) picker.current = null
    event.preventDefault()
  }
  function choose(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    if (picker.current !== owner) {
      input.value = ''
      return
    }
    // Atomically transfer the chooser grant before reading any native metadata or probing the host.
    const token = {},
      preflight = { picker, token }
    picker.current = token
    try {
      const chosen = input.files
      const allowed = () => permits(input)
      const draftLive = () =>
        (file === null || loading || downloadable.current === file) && picker.current === token
      if (!chosen?.length || !draftLive() || !allowed() || !draftLive()) {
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
        permits: allowed,
        preflight,
        publication: props.publication,
        prepare: () => props.prepareRead(() => draftLive() && allowed() && draftLive()),
        resetInput: () => {
          input.value = ''
        },
      })
    } finally {
      releaseImportPreflight(preflight)
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={props.inputId}>{t('panel.localFile.choose')}</label>
      <input
        ref={inputRef}
        id={props.inputId}
        type="file"
        multiple
        onClick={begin}
        aria-describedby={props.infoId}
        className="min-w-0 max-w-full"
        onChange={choose}
      />
    </div>
  )
}
