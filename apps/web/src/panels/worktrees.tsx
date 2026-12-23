import { attachWorktree, projectsTopic, worktreesTopic } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { definePanel, type PanelHostApi } from '@braskit/workbench'
import { GitBranchIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useStore } from 'zustand'
import { useBridge, useConnection, useSession, useWorkbenchProject } from '../providers.tsx'
import { textareaDisplayValue } from '../review-handoff/model.ts'
import { useReviewHandoffPreview } from '../review-handoff/preview.tsx'
import { errorKey, useStagedSnapshot, type WorktreeError } from './use-staged-snapshot.ts'

function Worktrees({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const bridge = useBridge()
  const projects = useStore(client.collection(projectsTopic))
  const worktrees = useStore(client.collection(worktreesTopic))
  const workbenchProject = useWorkbenchProject()
  const [selectedProjectId, setProjectId] = useState('')
  const projectId = workbenchProject ?? selectedProjectId
  const [worktreeId, setWorktreeId] = useState('')
  const [error, setError] = useState<WorktreeError | null>(null)
  const [attaching, setAttaching] = useState(false)
  const busy = useRef(false)
  const root = useRef<HTMLElement>(null)
  const draftRef = useRef<HTMLTextAreaElement>(null)
  const draftId = useId()
  const location = api.windowLocation
  const staged = useStagedSnapshot({
    client,
    root,
    location,
    projectId,
    worktreeId,
    scope: workbenchProject,
  })
  const { support, snapshot } = staged
  const pending = attaching || staged.pending
  const handoff = useReviewHandoffPreview({
    location,
    draftRef,
    source: snapshot,
    sourceLive: () => snapshot !== null && staged.permits(snapshot) && !busy.current,
    origin: 'worktrees',
  })
  const connected = connection.status === 'open'
  const canWrite =
    connected &&
    connection.session.scopes.includes('write') &&
    connection.session.scopes.includes('read')
  const parent = projects.byId[projectId]
  const chosen = worktrees.byId[worktreeId]
  const ready =
    support === true && canWrite && projects.status === 'ready' && worktrees.status === 'ready'
  const parentReady = parent?.inspection.status === 'ok' && parent.inspection.isGitRepo
  const shownError = error ?? staged.error

  async function request(operation: () => Promise<void>) {
    if (!ready || !parentReady || busy.current || staged.inFlight()) return
    handoff.retire()
    staged.clear()
    busy.current = true
    setAttaching(true)
    setError(null)
    try {
      await operation()
    } catch (cause) {
      setError(errorKey(cause))
    } finally {
      busy.current = false
      setAttaching(false)
    }
  }

  function attach() {
    if (!bridge) return
    void request(async () => {
      const path = await bridge.dialog.pickFolder()
      if (path === null) return
      const { worktreeId: attached } = await client.dispatch(attachWorktree, { projectId, path })
      setWorktreeId(attached)
    })
  }

  function refresh(button: HTMLButtonElement) {
    if (!ready || !parentReady || !chosen || chosen.projectId !== projectId || busy.current) return
    handoff.retire()
    setError(null)
    void staged.refresh(button)
  }

  return (
    <section
      ref={root}
      className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-4 text-sm"
      data-testid="panel-worktrees"
    >
      <p className="text-muted">{t('panel.worktrees.disclosure')}</p>
      {!connected ? (
        <p role="status">{t('panel.projects.offline')}</p>
      ) : support === null ? (
        <p role="status">{t('panel.projects.loading')}</p>
      ) : !support ? (
        <p role="status" data-testid="worktree-unavailable">
          {t('panel.worktrees.unavailable')}
        </p>
      ) : (
        <>
          <label className="grid gap-1">
            {t('panel.worktrees.project')}
            <select
              className="rounded-(--bk-radius) border border-border bg-surface p-2"
              value={projectId}
              disabled={workbenchProject !== null || pending || !ready}
              onChange={(event) => {
                setProjectId(event.target.value)
                setWorktreeId('')
                handoff.retire()
                staged.clear()
                setError(null)
              }}
            >
              <option value="">{t('panel.worktrees.choose')}</option>
              {projects.ids.flatMap((id) => {
                const row = projects.byId[id]
                return (workbenchProject === null || id === workbenchProject) &&
                  row?.inspection.status === 'ok' &&
                  row.inspection.isGitRepo
                  ? [
                      <option key={id} value={id}>
                        {row.name}
                      </option>,
                    ]
                  : []
              })}
            </select>
          </label>
          <div>
            <Button disabled={!ready || !parentReady || pending || !bridge} onClick={attach}>
              {t('panel.worktrees.attach')}
            </Button>
            {!bridge && <p className="mt-2 text-muted">{t('panel.worktrees.desktop')}</p>}
          </div>
          <label className="grid gap-1">
            {t('panel.worktrees.selection')}
            <select
              className="rounded-(--bk-radius) border border-border bg-surface p-2"
              value={worktreeId}
              disabled={pending || !ready || !parentReady}
              onChange={(event) => {
                setWorktreeId(event.target.value)
                handoff.retire()
                staged.clear()
                setError(null)
              }}
            >
              <option value="">{t('panel.worktrees.choose')}</option>
              {worktrees.ids.flatMap((id) => {
                const row = worktrees.byId[id]
                return row?.projectId === projectId
                  ? [
                      <option key={id} value={id}>
                        {row.path}
                      </option>,
                    ]
                  : []
              })}
            </select>
          </label>
          <div>
            <Button
              variant="secondary"
              disabled={!ready || !parentReady || chosen?.projectId !== projectId || pending}
              onClick={(event) => refresh(event.currentTarget)}
            >
              {t('panel.worktrees.refresh')}
            </Button>
          </div>
          {pending && <p role="status">{t('panel.projects.loading')}</p>}
          {shownError && (
            <p role="alert" className="text-error">
              {t(`panel.worktrees.${shownError}`)}
            </p>
          )}
          {snapshot && (
            <>
              <p className="text-muted">{t('panel.worktrees.snapshot')}</p>
              {snapshot.draft === '' ? (
                <p role="status">{t('panel.worktrees.empty')}</p>
              ) : (
                <>
                  <label htmlFor={draftId}>{t('panel.worktrees.snapshotText')}</label>
                  <textarea
                    id={draftId}
                    ref={draftRef}
                    data-testid="worktree-diff"
                    value={textareaDisplayValue(snapshot.draft)}
                    readOnly
                    rows={12}
                    spellCheck={false}
                    onSelect={handoff.selectionChanged}
                    className="min-w-0 resize-y rounded-(--bk-radius) border border-border bg-surface p-2 font-mono"
                  />
                  {workbenchProject !== null && location?.isPoppedOut() === false && handoff.action}
                </>
              )}
            </>
          )}
          {handoff.details}
        </>
      )}
    </section>
  )
}

export const worktreesPanel = definePanel({
  type: 'worktrees',
  title: (t) => t('panel.worktrees.title'),
  icon: GitBranchIcon,
  component: Worktrees,
  params: z.object({}),
})
