import { optimistic } from '@braskit/client-core'
import {
  projectsTopic,
  refreshProject,
  removeProject,
  renameProject,
  type Project,
} from '@braskit/contracts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
  Badge,
  Button,
  Input,
} from '@braskit/ui'
import { CheckIcon, PencilIcon, RefreshCwIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../providers.tsx'
import { projectErrorKey, type ProjectErrorKey } from './errors.ts'

const TONE = {
  ok: 'ok',
  pending: 'neutral',
  missing: 'warn',
  not_directory: 'warn',
  error: 'error',
} as const

export type RowError = ProjectErrorKey

/**
 * The error belongs to the panel, not to the row: a removal that fails brings the row back, and
 * the message has to be there for the new row to show.
 */
export function ProjectRow(props: {
  project: Project
  workbench:
    | { current: boolean; disabled: boolean; open(source: HTMLButtonElement): void }
    | undefined
  error: RowError | null
  onError(error: RowError | null): void
  /** One more command waits for the server, or one less. */
  onPending(change: 1 | -1): void
}): ReactElement {
  const { t } = useTranslation()
  const session = useSession()
  const { project } = props
  const { status, isGitRepo } = project.inspection
  const [draft, setDraft] = useState<string | null>(null)
  const { error, onError, onPending } = props

  /** A refusal rolls the change back and is told at the row; a broken link is no refusal. */
  async function run(action: () => Promise<unknown>): Promise<void> {
    onError(null)
    onPending(1)
    try {
      await action()
    } catch (cause) {
      onError(projectErrorKey(cause))
    } finally {
      onPending(-1)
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

  function remove(): void {
    void run(() =>
      session.dispatch(
        removeProject,
        { projectId: project.id },
        { optimistic: [optimistic(projectsTopic, { remove: [project.id] })] },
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
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('panel.projects.refresh')}
                title={t('panel.projects.refresh')}
                onClick={() =>
                  void run(() => session.dispatch(refreshProject, { projectId: project.id }))
                }
              >
                <RefreshCwIcon aria-hidden="true" />
              </Button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('common.remove')}
                    title={t('common.remove')}
                  >
                    <Trash2Icon aria-hidden="true" />
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogTitle>
                    {t('panel.projects.removeTitle', { name: project.name })}
                  </AlertDialogTitle>
                  <AlertDialogDescription>{t('panel.projects.removeHint')}</AlertDialogDescription>
                  <div className="flex justify-end gap-(--bk-space-2)">
                    <AlertDialogCancel asChild>
                      <Button variant="secondary">{t('common.cancel')}</Button>
                    </AlertDialogCancel>
                    <AlertDialogAction asChild>
                      <Button variant="danger" onClick={remove}>
                        {t('common.remove')}
                      </Button>
                    </AlertDialogAction>
                  </div>
                </AlertDialogContent>
              </AlertDialog>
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
      {props.workbench &&
        (props.workbench.current ? (
          <div>
            <Badge tone="accent">{t('panel.projects.currentWorkbench')}</Badge>
          </div>
        ) : (
          <div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
              aria-label={t('panel.projects.openWorkbenchNamed', {
                name: project.name,
                path: project.path,
              })}
              disabled={props.workbench.disabled}
              onClick={(event) => props.workbench?.open(event.currentTarget)}
            >
              {t('panel.projects.openWorkbench')}
            </Button>
          </div>
        ))}
      {error !== null && (
        <p role="alert" className="text-sm text-error" data-testid="project-error">
          {t(error)}
        </p>
      )}
    </li>
  )
}
