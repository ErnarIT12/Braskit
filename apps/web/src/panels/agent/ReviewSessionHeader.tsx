import type { CollectionState, CollectionStore } from '@braskit/client-core'
import type { AgentSession, Project } from '@braskit/contracts'
import type { PanelHostApi } from '@braskit/workbench'
import type { RefObject } from 'react'
import { MessageSquareIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ReviewSessionRename } from './ReviewSessionRename.tsx'

export function pickerPairMounted(
  root: HTMLDivElement | null,
  a: HTMLSelectElement,
  b: HTMLSelectElement,
) {
  return (
    !!root &&
    [root, a, b].every(
      (node) => node.isConnected && node.ownerDocument === window.document && root.contains(node),
    )
  )
}

export function ReviewSessionHeader({
  projects,
  project,
  projectId,
  workbenchProject,
  choices,
  current,
  sessionId,
  pending,
  batchEditing,
  linked,
  projectPicker,
  sessionPicker,
  chooseProject,
  chooseSession,
  sessionStore,
  host,
  selectionEpoch,
  permitsRename,
  selectionCurrent,
}: {
  projects: CollectionState<Project>
  project: Project | undefined
  projectId: string
  workbenchProject: string | null
  choices: readonly AgentSession[]
  current: AgentSession | undefined
  sessionId: string
  pending: boolean
  batchEditing: boolean
  linked: boolean
  projectPicker: RefObject<HTMLSelectElement | null>
  sessionPicker: RefObject<HTMLSelectElement | null>
  chooseProject(id: string): void
  chooseSession(id: string): void
  sessionStore: CollectionStore<AgentSession>
  host: Pick<PanelHostApi, 'windowLocation' | 'panelVisibility'>
  selectionEpoch: object
  permitsRename(): boolean
  selectionCurrent(): boolean
}) {
  const { t } = useTranslation()
  return (
    <header className="flex flex-wrap items-center gap-2 border-b border-border p-3">
      <MessageSquareIcon className="size-4 text-accent" aria-hidden="true" />
      <span className="font-mono font-medium">{t('panel.agent.provider')}</span>
      <select
        aria-label={t('panel.agent.project')}
        className="min-w-0 flex-1 rounded-(--bk-radius) border border-border bg-surface p-1"
        ref={projectPicker}
        value={project ? projectId : ''}
        disabled={
          workbenchProject !== null || pending || batchEditing || projects.status !== 'ready'
        }
        onChange={(event) => chooseProject(event.target.value)}
      >
        <option value="">{t('panel.agent.project')}</option>
        {projects.ids.map((id) => {
          const row = projects.byId[id]
          return row && (workbenchProject === null || id === workbenchProject) ? (
            <option key={id} value={id} disabled={row.inspection.status !== 'ok'}>
              {row.name} · {row.path}
            </option>
          ) : null
        })}
      </select>
      {project && (
        <select
          className="min-w-0 flex-1 rounded-(--bk-radius) border border-border bg-surface p-1"
          aria-label={t('panel.agent.session')}
          ref={sessionPicker}
          value={sessionId}
          disabled={pending || !linked}
          onChange={(event) => chooseSession(event.target.value)}
        >
          <option value="">{t('panel.agent.new')}</option>
          {choices.map((row) => (
            <option key={row.id} value={row.id}>
              {row.title || row.preview || row.id.slice(0, 8)}
            </option>
          ))}
        </select>
      )}
      {project && current && workbenchProject === projectId && (
        <ReviewSessionRename
          key={current.id}
          project={project}
          row={current}
          sessions={sessionStore}
          host={host}
          selectionEpoch={selectionEpoch}
          blocked={pending || batchEditing}
          permitsSelection={permitsRename}
          selectionCurrent={selectionCurrent}
        />
      )}
    </header>
  )
}
