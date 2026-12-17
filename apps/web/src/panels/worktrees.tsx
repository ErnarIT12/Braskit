import { RpcCallError } from '@braskit/client-core'
import {
  attachWorktree,
  projectsTopic,
  readStagedWorktreeDiff,
  worktreeSupport,
  worktreesTopic,
} from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { definePanel } from '@braskit/workbench'
import { GitBranchIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useStore } from 'zustand'
import { useBridge, useConnection, useSession, useWorkbenchProject } from '../providers.tsx'

type WorktreeError = 'unavailable' | 'invalid' | 'already' | 'diffUnavailable'

function errorKey(error: unknown): WorktreeError {
  if (error instanceof RpcCallError && error.data && typeof error.data === 'object') {
    const { data } = error
    if ('reason' in data) {
      if (data.reason === 'already_attached') return 'already'
      if (data.reason === 'diff_unavailable') return 'diffUnavailable'
      if (data.reason === 'git_unavailable') return 'unavailable'
    }
  }
  return 'invalid'
}

function Worktrees() {
  const { t } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const bridge = useBridge()
  const projects = useStore(client.collection(projectsTopic))
  const worktrees = useStore(client.collection(worktreesTopic))
  const [support, setSupport] = useState<boolean | null>(null)
  const workbenchProject = useWorkbenchProject()
  const [selectedProjectId, setProjectId] = useState('')
  const projectId = workbenchProject ?? selectedProjectId
  const [worktreeId, setWorktreeId] = useState('')
  const [diff, setDiff] = useState<{ id: string; text: string } | null>(null)
  const [error, setError] = useState<WorktreeError | null>(null)
  const [pending, setPending] = useState(false)
  const busy = useRef(false)
  const connected = connection.status === 'open'
  const canWrite = connected && connection.session.scopes.includes('write')
  const parent = projects.byId[projectId]
  const chosen = worktrees.byId[worktreeId]
  const ready =
    support === true && canWrite && projects.status === 'ready' && worktrees.status === 'ready'
  const parentReady = parent?.inspection.status === 'ok' && parent.inspection.isGitRepo

  useEffect(() => {
    if (!connected) return
    let active = true
    void client.rpc.call(worktreeSupport, {}).then(
      ({ available }) => {
        if (active) setSupport(available)
      },
      () => {
        if (active) setSupport(false)
      },
    )
    return () => {
      active = false
    }
  }, [client, connected])

  async function request(operation: () => Promise<void>) {
    if (!ready || !parentReady || busy.current) return
    busy.current = true
    setPending(true)
    setError(null)
    try {
      await operation()
    } catch (cause) {
      setError(errorKey(cause))
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  function attach() {
    if (!bridge) return
    void request(async () => {
      const path = await bridge.dialog.pickFolder()
      if (path === null) return
      const { worktreeId: attached } = await client.dispatch(attachWorktree, { projectId, path })
      setDiff(null)
      setWorktreeId(attached)
    })
  }

  function refresh() {
    if (!chosen || chosen.projectId !== projectId) return
    void request(async () => {
      // Remove any prior display if verification now fails; never show it as current.
      setDiff(null)
      const { text } = await client.rpc.call(readStagedWorktreeDiff, { worktreeId })
      setDiff({ id: worktreeId, text })
    })
  }

  return (
    <section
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
                setDiff(null)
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
                setDiff(null)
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
              onClick={refresh}
            >
              {t('panel.worktrees.refresh')}
            </Button>
          </div>
          {pending && <p role="status">{t('panel.projects.loading')}</p>}
          {error && (
            <p role="alert" className="text-error">
              {t(`panel.worktrees.${error}`)}
            </p>
          )}
          {diff?.id === worktreeId &&
            (diff.text === '' ? (
              <p role="status">{t('panel.worktrees.empty')}</p>
            ) : (
              <pre
                className="overflow-auto whitespace-pre-wrap break-all rounded-(--bk-radius) border border-border bg-surface p-3"
                data-testid="worktree-diff"
              >
                {diff.text}
              </pre>
            ))}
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
