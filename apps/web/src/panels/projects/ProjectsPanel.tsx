import { projectsTopic, type Project } from '@braskit/contracts'
import { cn } from '@braskit/ui'
import { useMemo, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { useSession } from '../../providers.tsx'
import { ProjectRow } from './ProjectRow.tsx'

/** By name without regard to case, by the rules of the interface language. */
function sortProjects(projects: Project[], language: string): Project[] {
  const collator = new Intl.Collator(language, { sensitivity: 'base' })
  return projects.sort(
    (a, b) =>
      collator.compare(a.name, b.name) ||
      a.pathKey.localeCompare(b.pathKey) ||
      (a.id < b.id ? -1 : 1),
  )
}

export function ProjectsPanel(): ReactElement {
  const { t, i18n } = useTranslation()
  const collection = useStore(useSession().collection(projectsTopic))
  const projects = useMemo(
    () =>
      sortProjects(
        collection.ids.flatMap((id) => collection.byId[id] ?? []),
        i18n.language,
      ),
    [collection.ids, collection.byId, i18n.language],
  )
  const stale = collection.status === 'stale'
  return (
    <div className="flex h-full flex-col overflow-auto" data-testid="panel-projects">
      {stale && (
        <p
          className="border-b border-border bg-surface px-(--bk-space-4) py-(--bk-space-1) text-xs text-warn"
          role="status"
          data-testid="projects-offline"
        >
          {t('panel.projects.offline')}
        </p>
      )}
      {collection.status === 'loading' && (
        <p className="p-(--bk-space-4) text-sm text-muted" data-testid="projects-loading">
          {t('panel.projects.loading')}
        </p>
      )}
      {collection.status !== 'loading' && projects.length === 0 && (
        <p className="p-(--bk-space-4) text-sm text-muted" data-testid="projects-empty">
          {t('panel.projects.empty')}
        </p>
      )}
      <ul
        className={cn('flex flex-col', stale && 'opacity-60')}
        data-testid="projects-list"
        data-stale={stale}
      >
        {projects.map((project) => (
          <ProjectRow key={project.id} project={project} />
        ))}
      </ul>
    </div>
  )
}
