import type { ClientSession } from '@braskit/client-core'
import { ProjectId, projectsTopic } from '@braskit/contracts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Button,
} from '@braskit/ui'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { registration, shared, valid, type Ticket } from './authority.ts'
import type { DraftMarkers } from './drafts.ts'

export function ProjectSwitcher({
  client,
  value,
  markers,
  choose,
}: {
  client: ClientSession
  value: string
  markers: DraftMarkers
  choose(id: string): void
}) {
  const { t } = useTranslation()
  const store = client.collection(projectsTopic)
  const projects = useStore(store)
  const link = useStore(client.connection)
  const picker = useRef<HTMLSelectElement>(null)
  const held = useRef<Ticket | null>(null)
  const [pending, setPending] = useState<Ticket | null>(null)
  const [changedIn, setChangedIn] = useState<DraftMarkers | null>(null)

  function close() {
    held.current = null
    setPending(null)
  }
  useLayoutEffect(() => {
    // Invalidate synchronously, including remove/rollback or disconnect/reconnect in one React batch.
    function check() {
      const ticket = held.current
      if (ticket && !valid(ticket, markers, value, store.getState(), client.connection.getState()))
        close()
    }
    check()
    const offRows = store.subscribe(check)
    const offLink = client.connection.subscribe(check)
    return () => {
      offRows()
      offLink()
    }
  }, [client, store, value, markers])

  function request(to: string) {
    if (to === value || held.current || (to && !ProjectId.safeParse(to).success)) return
    setChangedIn(null)
    const rows = store.getState()
    const source = registration(rows, value),
      target = registration(rows, to)
    if (!source || !target) return
    const revision = markers.current()
    if (!revision) {
      choose(to)
      return
    }
    const ticket: Ticket = {
      markers,
      revision,
      connection: client.connection.getState(),
      from: value,
      source,
      to,
      target,
    }
    if (!valid(ticket, markers, value, rows, ticket.connection)) {
      setChangedIn(markers)
      return
    }
    held.current = ticket
    setPending(ticket)
  }

  function confirm(ticket: Ticket) {
    if (held.current !== ticket) return
    close()
    if (!valid(ticket, markers, value, store.getState(), client.connection.getState())) return
    const latest = markers.current()
    if (latest && latest !== ticket.revision) {
      setChangedIn(markers)
      return
    }
    choose(ticket.to)
  }
  const dialog = pending && valid(pending, markers, value, projects, link) ? pending : null

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1">
      <label htmlFor="workbench-project">{t('shell.projectLayout.label')}</label>
      <select
        ref={picker}
        id="workbench-project"
        className="min-w-0 max-w-full rounded-(--bk-radius) border border-border bg-surface px-2"
        value={value}
        disabled={projects.status !== 'ready'}
        onChange={(e) => request(e.currentTarget.value)}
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
      {changedIn === markers && (
        <p role="status" className="text-xs text-muted">
          {t('shell.projectLayout.switchChanged')}
        </p>
      )}
      <AlertDialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) close()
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
                  dialog.target === shared ? t('shell.projectLayout.shared') : dialog.target.name,
              })}
            </AlertDialogDescription>
            <div className="flex flex-wrap justify-end gap-2">
              <AlertDialogCancel asChild>
                <Button variant="secondary">{t('shell.projectLayout.stay')}</Button>
              </AlertDialogCancel>
              <AlertDialogAction asChild>
                <Button variant="danger" onClick={() => confirm(dialog)}>
                  {t('shell.projectLayout.discard')}
                </Button>
              </AlertDialogAction>
            </div>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </div>
  )
}
