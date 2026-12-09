import type { Project } from '@braskit/contracts'
import { Badge } from '@braskit/ui'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

const TONE = {
  ok: 'ok',
  pending: 'neutral',
  missing: 'warn',
  not_directory: 'warn',
  error: 'error',
} as const

export function ProjectRow(props: { project: Project }): ReactElement {
  const { t } = useTranslation()
  const { project } = props
  const { status, isGitRepo } = project.inspection
  return (
    <li
      className="flex flex-col gap-(--bk-space-1) border-b border-border px-(--bk-space-4) py-(--bk-space-2)"
      data-testid="project-row"
      data-project-id={project.id}
      data-inspection={status}
    >
      <div className="flex flex-wrap items-center gap-(--bk-space-2)">
        <span className="min-w-0 truncate text-sm font-medium" data-testid="project-name">
          {project.name}
        </span>
        <Badge tone={TONE[status]} data-testid="project-status">
          {t(`panel.projects.inspection.${status}`)}
        </Badge>
        {isGitRepo && <Badge tone="accent">{t('panel.projects.git')}</Badge>}
      </div>
      <p className="font-mono text-xs break-all text-muted" data-testid="project-path">
        {project.path}
      </p>
    </li>
  )
}
