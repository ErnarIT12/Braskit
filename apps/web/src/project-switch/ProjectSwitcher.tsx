import type { ClientSession } from '@braskit/client-core'
import { ProjectId } from '@braskit/contracts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Button,
} from '@braskit/ui'
import { useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { shared } from './authority.ts'
import { ProjectSwitchContext, useProjectSwitchController } from './use-project-switch.ts'
import type { DraftMarkers } from './drafts.ts'

export function ProjectSwitcher({
  client,
  value,
  markers,
  choose,
  children,
}: {
  client: ClientSession
  value: string
  markers: DraftMarkers
  choose(id: string): void
  children?: ReactNode
}) {
  const { t } = useTranslation()
  const picker = useRef<HTMLSelectElement>(null)
  const controller = useProjectSwitchController({
    client,
    value,
    markers,
    choose: (id) => {
      choose(id)
      if (picker.current?.isConnected && !picker.current.disabled) picker.current.focus()
    },
  })
  const { projects, dialog } = controller

  return (
    <ProjectSwitchContext value={controller.rowRoute}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        <label htmlFor="workbench-project">{t('shell.projectLayout.label')}</label>
        <select
          ref={picker}
          id="workbench-project"
          className="min-w-0 max-w-full rounded-(--bk-radius) border border-border bg-surface px-2"
          value={value}
          disabled={!controller.available}
          onChange={(e) => {
            const source = e.currentTarget
            controller.requestSelector(
              source.value,
              source,
              () => picker.current === source && !source.disabled,
            )
          }}
        >
          <option value="">{t('shell.projectLayout.shared')}</option>
          {projects.ids.flatMap((id) => {
            const row = projects.byId[id]
            return row && ProjectId.safeParse(id).success
              ? [
                  <option key={id} value={id}>
                    {row.name}
                  </option>,
                ]
              : []
          })}
        </select>
        {controller.changed && (
          <p role="status" className="text-xs text-muted">
            {t('shell.projectLayout.switchChanged')}
          </p>
        )}
        <AlertDialog
          open={!!dialog}
          onOpenChange={(open) => {
            if (!open) controller.close()
          }}
        >
          {dialog && (
            <AlertDialogContent
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                if (picker.current?.isConnected && !picker.current.disabled) picker.current.focus()
              }}
            >
              <AlertDialogTitle>{t('shell.projectLayout.switchTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('shell.projectLayout.switchDescription', {
                  name:
                    dialog.ticket.target === shared
                      ? t('shell.projectLayout.shared')
                      : dialog.ticket.target.name,
                })}
              </AlertDialogDescription>
              <div className="flex flex-wrap justify-end gap-2">
                <AlertDialogCancel asChild>
                  <Button variant="secondary">{t('shell.projectLayout.stay')}</Button>
                </AlertDialogCancel>
                <AlertDialogAction asChild>
                  <Button variant="danger" onClick={() => controller.confirm(dialog)}>
                    {t('shell.projectLayout.discard')}
                  </Button>
                </AlertDialogAction>
              </div>
            </AlertDialogContent>
          )}
        </AlertDialog>
      </div>
      {children}
    </ProjectSwitchContext>
  )
}
