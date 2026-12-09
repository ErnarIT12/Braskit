import { optimistic } from '@braskit/client-core'
import { projectsTopic, renameProject, type Project } from '@braskit/contracts'
import { Badge, Button, Input } from '@braskit/ui'
import { CheckIcon, PencilIcon, XIcon } from 'lucide-react'
import { useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../providers.tsx'
import { projectErrorKey } from './errors.ts'

const TONE = {
  ok: 'ok',
  pending: 'neutral',
  missing: 'warn',
  not_directory: 'warn',
  error: 'error',
} as const

export function ProjectRow(props: { project: Project }): ReactElement {
  const { t } = useTranslation()
  const session = useSession()
  const { project } = props
  const { status, isGitRepo } = project.inspection
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<ReturnType<typeof projectErrorKey> | null>(null)

  /** A refusal rolls the change back and is told at the row; a broken link is no refusal. */
  async function run(action: () => Promise<unknown>): Promise<void> {
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(projectErrorKey(cause))
    }
  }

  function rename(event: FormEvent): void {
    event.preventDefault()
    const name = (draft ?? '').trim()
    setDraft(null)
    if (name === '' || name === project.name) return
    void run(() =>
      session.dispatch(
        renameProject,
        { projectId: project.id, name },
        { optimistic: [optimistic(projectsTopic, { upsert: [{ ...project, name }] })] },
      ),
    )
  }

  const onEditorKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    // The key closes the editor only, not a dialog or anything else around the panel.
    event.stopPropagation()
    setDraft(null)
  }

  return (
    <li
      className="flex flex-col gap-(--bk-space-1) border-b border-border px-(--bk-space-4) py-(--bk-space-2)"
      data-testid="project-row"
      data-project-id={project.id}
      data-inspection={status}
    >
      <div className="flex flex-wrap items-center gap-(--bk-space-2)">
        {draft === null ? (
          <>
            <span className="min-w-0 truncate text-sm font-medium" data-testid="project-name">
              {project.name}
            </span>
            <Badge tone={TONE[status]} data-testid="project-status">
              {t(`panel.projects.inspection.${status}`)}
            </Badge>
            {isGitRepo && <Badge tone="accent">{t('panel.projects.git')}</Badge>}
            <span className="ml-auto flex items-center gap-(--bk-space-1)">
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('common.rename')}
                title={t('common.rename')}
                onClick={() => setDraft(project.name)}
              >
                <PencilIcon aria-hidden="true" />
              </Button>
            </span>
          </>
        ) : (
          <form className="flex min-w-0 flex-1 gap-(--bk-space-2)" onSubmit={rename}>
            <Input
              autoFocus
              value={draft}
              maxLength={120}
              aria-label={t('panel.projects.nameLabel')}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onEditorKey}
            />
            <Button
              type="submit"
              variant="ghost"
              size="icon"
              aria-label={t('common.save')}
              title={t('common.save')}
            >
              <CheckIcon aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('common.cancel')}
              title={t('common.cancel')}
              onClick={() => setDraft(null)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </form>
        )}
      </div>
      <p className="font-mono text-xs break-all text-muted" data-testid="project-path">
        {project.path}
      </p>
      {error !== null && (
        <p role="alert" className="text-sm text-error" data-testid="project-error">
          {t(error)}
        </p>
      )}
    </li>
  )
}
