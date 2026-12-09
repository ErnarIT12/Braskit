import { RpcCallError } from '@braskit/client-core'
import type { WorkbenchApi } from '@braskit/workbench'
import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { addRequests } from './add-request.ts'
import { fakeProjectsSession } from './fake-session.ts'
import { projectsPanel } from './index.ts'
import { folderBridge, renderProjects } from './render.tsx'

afterEach(() => {
  cleanup()
  addRequests.setState({ pending: false })
})

const add = (text = 'Add project\u2026') => screen.getByRole('button', { name: text })

test('the desktop app adds the folder that the dialog returns', async () => {
  const { session, calls } = fakeProjectsSession([])
  const pickFolder = vi.fn(async () => 'C:/work/site')
  renderProjects(session, { bridge: folderBridge(pickFolder) })
  await userEvent.click(add())
  await waitFor(() => expect(calls).toHaveLength(1))
  expect(pickFolder).toHaveBeenCalledTimes(1)
  expect(calls[0]).toEqual({ name: 'project.add', input: { path: 'C:/work/site' } })
  expect(screen.queryByRole('textbox')).toBeNull()
})

test('a cancelled dialog sends nothing', async () => {
  const { session, dispatch } = fakeProjectsSession([])
  const pickFolder = vi.fn(async () => null)
  renderProjects(session, { bridge: folderBridge(pickFolder) })
  await userEvent.click(add())
  await waitFor(() => expect(pickFolder).toHaveBeenCalledTimes(1))
  await act(async () => {})
  expect(dispatch).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a browser has a field for the path of the folder', async () => {
  const { session, calls } = fakeProjectsSession([])
  renderProjects(session)
  const field = screen.getByRole('textbox', { name: 'Folder path' })
  const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(submit.disabled).toBe(true)
  await userEvent.type(field, '  C:/work/site  ')
  await userEvent.click(submit)
  await waitFor(() => expect(calls).toHaveLength(1))
  expect(calls[0]).toEqual({ name: 'project.add', input: { path: 'C:/work/site' } })
  await waitFor(() => expect((field as HTMLInputElement).value).toBe(''))
})

test('the path is sent with the enter key too', async () => {
  const { session, calls } = fakeProjectsSession([])
  renderProjects(session)
  await userEvent.type(screen.getByRole('textbox', { name: 'Folder path' }), '/srv/site{Enter}')
  await waitFor(() => expect(calls).toHaveLength(1))
})

test('a failed command keeps the path and says that it failed', async () => {
  const { session } = fakeProjectsSession([], {
    handler: () => Promise.reject(new RpcCallError('internal', 'Internal error')),
  })
  renderProjects(session)
  const field = screen.getByRole('textbox', { name: 'Folder path' })
  await userEvent.type(field, '/srv/site{Enter}')
  expect((await screen.findByRole('alert')).textContent).toBe('The server could not do that.')
  expect((field as HTMLInputElement).value).toBe('/srv/site')
})

test('the button of the empty state starts the same flow', async () => {
  const { session, calls } = fakeProjectsSession([])
  const pickFolder = vi.fn(async () => '/srv/site')
  renderProjects(session, { bridge: folderBridge(pickFolder) })
  const empty = screen.getByTestId('projects-empty')
  await userEvent.click(empty.querySelector('button')!)
  await waitFor(() => expect(calls).toHaveLength(1))
})

test('the add command opens the panel and starts the flow', async () => {
  const { session, calls } = fakeProjectsSession([])
  const pickFolder = vi.fn(async () => '/srv/site')
  renderProjects(session, { bridge: folderBridge(pickFolder) })
  const command = projectsPanel.commands.find(({ id }) => id === 'projects.add')!
  const openPanel = vi.fn()
  const workbench = { openPanel } as unknown as WorkbenchApi
  await act(async () => {
    await command.run({ workbench, t: ((key: string) => key) as never, services: {} as never })
  })
  expect(openPanel).toHaveBeenCalledWith('projects')
  await waitFor(() => expect(calls).toHaveLength(1))
})

test('a rejected path says what is wrong with it', async () => {
  const { session } = fakeProjectsSession([], {
    handler: () =>
      Promise.reject(new RpcCallError('rejected', 'No such folder', { reason: 'not_found' })),
  })
  renderProjects(session)
  await userEvent.type(screen.getByRole('textbox', { name: 'Folder path' }), '/srv/none{Enter}')
  expect((await screen.findByRole('alert')).textContent).toBe('The folder does not exist.')
})
