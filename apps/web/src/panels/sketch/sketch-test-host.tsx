import type { ClientSession } from '@braskit/client-core'
import { createI18n } from '@braskit/i18n'
import { fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { vi } from 'vitest'
import { StrictMode } from 'react'
import { AppProviders, WorkbenchProjectContext } from '../../providers.tsx'
import { ProjectSwitchContext } from '../../project-switch/use-project-switch.ts'
import { fakeProjectsSession } from '../projects/fake-session.ts'
import { SketchBoardsContext } from './context.ts'
import { createSketchBoards } from './model.ts'
import { sketchPanel } from './SketchPanel.tsx'

export function setup(language: 'en' | 'ru' = 'en', strict = false, routeProof = true) {
  const boards = createSketchBoards()
  const i18n = createI18n(language)
  const Panel = sketchPanel.component
  const { session: base, connection } = fakeProjectsSession([])
  const call = vi.fn(async () => ({ configured: false }))
  const session = { ...base, rpc: { call } } as unknown as ClientSession
  const listeners = new Set<(outside: boolean) => void>()
  let outside = false
  const windowLocation = {
    isPoppedOut: () => outside,
    onChange(fn: (outside: boolean) => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  }
  let panelVisible = true
  let routeAllowed = true
  const showListeners = new Set<(visible: boolean) => void>()
  const panelVisibility = {
    isVisible: () => panelVisible,
    onChange(fn: (visible: boolean) => void) {
      showListeners.add(fn)
      return () => void showListeners.delete(fn)
    },
  }
  function show(value: boolean) {
    panelVisible = value
    for (const fn of showListeners) fn(value)
  }
  function move(value: boolean) {
    outside = value
    for (const fn of listeners) fn(value)
  }
  function view(project: string | null) {
    return (
      <AppProviders i18n={i18n} session={session}>
        <SketchBoardsContext value={boards}>
          <ProjectSwitchContext
            value={
              routeProof
                ? {
                    client: session,
                    value: project ?? '',
                    available: true,
                    permitsScope: () => routeAllowed,
                    cancelFrom() {},
                    requestRow() {},
                  }
                : null
            }
          >
            <WorkbenchProjectContext value={project}>
              <Panel
                key={project}
                panelId="sketch"
                params={{}}
                api={{
                  setTitle() {},
                  close() {},
                  updateParams() {},
                  windowLocation,
                  panelVisibility,
                }}
              />
            </WorkbenchProjectContext>
          </ProjectSwitchContext>
        </SketchBoardsContext>
      </AppProviders>
    )
  }
  const scopedView = (project: string | null) =>
    strict ? <StrictMode>{view(project)}</StrictMode> : view(project)
  const { rerender, unmount } = render(scopedView(routeProof ? 'alpha' : null))
  return {
    boards,
    move,
    show,
    setRoute: (value: boolean) => {
      routeAllowed = value
    },
    connection,
    call,
    unmount,
    choose: (project: string | null) => rerender(scopedView(project)),
  }
}

export async function openSample() {
  await userEvent.click(screen.getByRole('button', { name: 'Select a sample area' }))
  return screen.getByRole('group', { name: 'Sample area preview' })
}

// Offline generated 200×100 still PNG with solid RGB pixels; no user file or filename.
const SOLID_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAIAAABM5OhcAAABG0lEQVR4nO3SQQkAIADAQLsZ0nw2sYRDkIMLsMfGXhOuG88L+JKxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLxAH6YDlK7VHCmAAAAABJRU5ErkJggg=='

export function pickPng(valid = true) {
  const input = screen.getByLabelText('Choose local PNG…')
  const bytes = valid
    ? Uint8Array.from(atob(SOLID_PNG), (c) => c.charCodeAt(0))
    : new Uint8Array(24)
  const file = new File([bytes], 'should-not-be-displayed.png', { type: 'image/png' })
  // jsdom has no Blob.arrayBuffer in some versions. The offline fixture supplies exact bytes.
  Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(bytes.buffer) })
  fireEvent.click(screen.getByRole('button', { name: 'Choose local PNG…' }))
  fireEvent.change(input, { target: { files: [file] } })
}
