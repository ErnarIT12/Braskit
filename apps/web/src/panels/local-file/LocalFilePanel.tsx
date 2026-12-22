import { Button } from '@braskit/ui'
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
  type ReviewDiffLine as TextDiffLine,
} from '../agent/compare-review.ts'
import { readLocalText, type LocalTextRead } from './read-text.ts'

type LocalFile = { name: string; original: string; draft: string }
type State = {
  owner: object
  file: LocalFile | null
  diff: readonly TextDiffLine[] | null
  status: 'idle' | 'loading' | 'unsupported' | 'tooLarge' | 'draftLimit'
}

/** A selected filename is display data, not a path or a workbench title. */
function displayName(name: string): string {
  return name.slice(0, 255).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '�')
}

function LocalFilePanel({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const session = useSession()
  const connection = useConnection()
  const project = useWorkbenchProject()
  const location = api.windowLocation
  const owner = useMemo(() => ({}), [session, connection, project, location])
  const [poppedOut, setPoppedOut] = useState(() => location?.isPoppedOut() ?? true)
  const [state, setState] = useState<State | null>(null)
  const active = useRef<LocalTextRead | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const draftId = useId()
  const infoId = useId()
  const available = location !== undefined && !poppedOut
  const view = available && state?.owner === owner ? state : null
  const file = view?.file ?? null
  const loading = view?.status === 'loading'

  const cancel = useCallback(() => {
    const read = active.current
    active.current = null
    read?.cancel()
  }, [])
  const clear = useCallback(() => {
    cancel()
    setState(null)
  }, [cancel])

  useLayoutEffect(() => {
    clear()
    return cancel
  }, [owner, clear, cancel])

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

  async function choose(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.currentTarget
    const files = input.files
    const selected = files?.length === 1 ? files[0] : null
    input.value = ''
    if (
      !selected ||
      !location ||
      location.isPoppedOut() ||
      input.ownerDocument.defaultView !== window ||
      connection !== session.connection.getState()
    ) {
      return
    }
    cancel()
    const read = readLocalText(selected)
    active.current = read
    setState({ owner, file, diff: null, status: 'loading' })
    const result = await read.result
    if (active.current !== read) return
    active.current = null
    if (
      location.isPoppedOut() ||
      input.ownerDocument.defaultView !== window ||
      connection !== session.connection.getState()
    ) {
      return
    }
    if (result.kind === 'ready') {
      setState({
        owner,
        file: { name: displayName(selected.name), original: result.text, draft: result.text },
        diff: null,
        status: 'idle',
      })
    } else {
      setState({
        owner,
        file,
        diff: null,
        status: result.kind === 'cancelled' ? 'idle' : result.kind,
      })
    }
  }

  function edit(draft: string): void {
    if (!file || loading) return
    if (!textFits(draft) || draft.includes('\0')) {
      setState({ owner, file, diff: null, status: 'draftLimit' })
      return
    }
    setState({ owner, file: { ...file, draft }, diff: null, status: 'idle' })
  }

  return (
    <section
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
              aria-describedby={infoId}
              className="min-w-0 max-w-full"
              onChange={(event) => void choose(event)}
            />
          </div>
          {loading && <p role="status">{t('panel.localFile.loading')}</p>}
          {view && view.status !== 'idle' && view.status !== 'loading' && (
            <p role="alert" className="text-error">
              {t(`panel.localFile.error.${view.status}`)}
            </p>
          )}
          {file && !loading && (
            <>
              <p data-testid="local-file-name" dir="auto">
                {file.name}
              </p>
              <div className="grid min-w-0 gap-1">
                <label htmlFor={draftId}>{t('panel.localFile.draft')}</label>
                <textarea
                  id={draftId}
                  value={file.draft}
                  onChange={(event) => edit(event.target.value)}
                  rows={10}
                  spellCheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  className="min-w-0 resize-y rounded-(--bk-radius) border border-border bg-bg p-2 font-mono text-fg"
                />
              </div>
            </>
          )}
          {view && (
            <div className="flex flex-wrap gap-2">
              {file && !loading && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      setState({
                        owner,
                        file,
                        diff: diffText(file.original, file.draft),
                        status: 'idle',
                      })
                    }
                  >
                    {t('panel.localFile.compare')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => edit(file.original)}
                  >
                    {t('panel.localFile.reset')}
                  </Button>
                </>
              )}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  clear()
                  inputRef.current?.focus()
                }}
              >
                {t('panel.localFile.clear')}
              </Button>
            </div>
          )}
          {view?.diff && <DraftDiff lines={view.diff} />}
        </>
      ) : (
        <p role="status">{t('panel.localFile.dockedOnly')}</p>
      )}
    </section>
  )
}

function DraftDiff({ lines }: { lines: readonly TextDiffLine[] }) {
  const { t } = useTranslation()
  if (lines.every((line) => line.kind === 'same')) {
    return <p role="status">{t('panel.localFile.noChanges')}</p>
  }
  return (
    <pre
      aria-label={t('panel.localFile.compare')}
      className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere border border-border p-2 font-mono"
      data-testid="local-file-diff"
    >
      {lines.map((line, index) => (
        <span
          key={index}
          className={
            line.kind === 'added' ? 'text-accent' : line.kind === 'removed' ? 'text-error' : ''
          }
        >
          {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : '  '}
          {line.text}
          {'\n'}
        </span>
      ))}
    </pre>
  )
}

export const localFilePanel = definePanel({
  type: 'local-file',
  title: (t) => t('panel.localFile.title'),
  icon: FileTextIcon,
  component: LocalFilePanel,
  params: z.strictObject({}),
})
