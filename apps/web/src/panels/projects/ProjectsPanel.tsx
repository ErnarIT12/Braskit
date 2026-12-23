import { projectsTopic, type Project } from '@braskit/contracts'
import { Button, cn } from '@braskit/ui'
import type { PanelHostApi } from '@braskit/workbench'
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { useSession } from '../../providers.tsx'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { useReviewSendOrigin } from '../../review-send-origin.ts'
import { AddProject } from './AddProject.tsx'
import { requestAddProject } from './add-request.ts'
import { ProjectRow, type RowError } from './ProjectRow.tsx'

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

export function ProjectsPanel({ api }: { api: PanelHostApi }): ReactElement {
  const { t, i18n } = useTranslation()
  const client = useSession()
  const collection = useStore(client.collection(projectsTopic))
  const context = useContext(ProjectSwitchContext)
  const route = context?.client === client ? context : null
  const root = useRef<HTMLDivElement>(null)
  const location = api.windowLocation
  const origin = useReviewSendOrigin(location)
  const cancelFrom = route?.cancelFrom
  useLayoutEffect(() => {
    const element = root.current
    return () => {
      if (element) cancelFrom?.(element)
    }
  }, [cancelFrom])
  const projects = useMemo(
    () =>
      sortProjects(
        collection.ids.flatMap((id) => collection.byId[id] ?? []),
        i18n.language,
      ),
    [collection.ids, collection.byId, i18n.language],
  )
  const [errors, setErrors] = useState<Readonly<Record<string, RowError>>>({})
  const setError = (id: string, error: RowError | null) =>
    setErrors(({ [id]: _previous, ...rest }) => (error === null ? rest : { ...rest, [id]: error }))
  // Counted here and not at the row: a removed row is gone before the server has answered.
  const [pending, setPending] = useState(0)
  const stale = collection.status === 'stale'
  return (
    <div ref={root} className="flex h-full flex-col overflow-auto" data-testid="panel-projects">
      <AddProject />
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
        <div
          className="flex flex-col items-start gap-(--bk-space-3) p-(--bk-space-4)"
          data-testid="projects-empty"
        >
          <p className="text-sm text-muted">{t('panel.projects.empty')}</p>
          <Button variant="secondary" onClick={requestAddProject}>
            {t('common.add')}
          </Button>
        </div>
      )}
      <ul
        className={cn('flex flex-col', stale && 'opacity-60')}
        data-testid="projects-list"
        data-stale={stale}
        aria-busy={pending > 0}
      >
        {projects.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            workbench={
              route
                ? {
                    current: route.value === project.id,
                    disabled: !route.available || origin.outside,
                    open: (source) => {
                      const element = root.current
                      if (!location || !element) return
                      route.requestRow(
                        project,
                        source,
                        location,
                        () =>
                          origin.permits() &&
                          root.current === element &&
                          element.isConnected &&
                          element.ownerDocument === window.document &&
                          element.contains(source) &&
                          source.closest('[data-project-id]')?.getAttribute('data-project-id') ===
                            project.id,
                      )
                    },
                  }
                : undefined
            }
            error={errors[project.id] ?? null}
            onError={(error) => setError(project.id, error)}
            onPending={(change) => setPending((count) => count + change)}
          />
        ))}
      </ul>
    </div>
  )
}
