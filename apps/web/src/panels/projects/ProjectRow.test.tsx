import { RpcCallError } from '@braskit/client-core'
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { fakeProjectsSession, project } from './fake-session.ts'
import { renderProjects } from './render.tsx'

afterEach(cleanup)

const ID = '00000000-0000-4000-8000-000000000001'
const name = () => screen.getByTestId('project-name').textContent
/** Whether the list says that a command is still waiting for the server. */
const busy = () => screen.getByTestId('projects-list').getAttribute('aria-busy')

async function startRename(to?: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
  const field = screen.getByRole('textbox', { name: 'Project name' })
  if (to !== undefined) {
    await userEvent.clear(field)
    await userEvent.type(field, to)
  }
  return field
}

test('renaming shows the new name at once and keeps it when the server agrees', async () => {
  const outcome = Promise.withResolvers<unknown>()
  const { session, calls, confirm } = fakeProjectsSession([project(ID, 'site')], {
    handler: async () => outcome.promise,
  })
  renderProjects(session)
  expect(busy()).toBe('false')
  await startRename('portal')
  await userEvent.keyboard('{Enter}')

  // The command is still out.
  expect(busy()).toBe('true')
  expect(calls).toEqual([{ name: 'project.rename', input: { projectId: ID, name: 'portal' } }])
  expect(name()).toBe('portal')
  expect(screen.queryByRole('textbox', { name: 'Project name' })).toBeNull()

  await act(async () => {
    confirm({ upsert: [project(ID, 'portal')] })
    outcome.resolve({ position: 2 })
  })
  expect(busy()).toBe('false')
  expect(name()).toBe('portal')
  expect(screen.queryByTestId('project-error')).toBeNull()
})

test('a rejected rename brings the old name back and says why at the row', async () => {
  const { session } = fakeProjectsSession([project(ID, 'site')], {
    handler: () => Promise.reject(new RpcCallError('rejected', 'No such project', { reason: 'x' })),
  })
  renderProjects(session)
  await startRename('portal')
  await userEvent.keyboard('{Enter}')

  const error = await screen.findByTestId('project-error')
  expect(busy()).toBe('false')
  expect(name()).toBe('site')
  expect(within(screen.getByTestId('project-row')).getByRole('alert')).toBe(error)
  expect(error.textContent).toBe('The server could not do that.')
})

test('a link that breaks while the command is out is not a rejection', async () => {
  const outcome = Promise.withResolvers<unknown>()
  const { session, store } = fakeProjectsSession([project(ID, 'site')], {
    handler: async () => outcome.promise,
  })
  renderProjects(session)
  await startRename('portal')
  await userEvent.keyboard('{Enter}')

  act(() => store.setState({ status: 'stale' }))
  expect(name()).toBe('portal')
  expect(screen.getByTestId('projects-list').dataset.stale).toBe('true')
  expect(screen.queryByTestId('project-error')).toBeNull()

  await act(async () => outcome.reject(new RpcCallError('rejected', 'Gone', { reason: 'x' })))
  expect(name()).toBe('site')
  expect(screen.getByTestId('project-error')).toBeTruthy()
})

test('the save button sends the new name too, and the name is trimmed', async () => {
  const { session, calls } = fakeProjectsSession([project(ID, 'site')])
  renderProjects(session)
  await startRename('  portal ')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(calls).toHaveLength(1))
  expect(calls[0]?.input).toEqual({ projectId: ID, name: 'portal' })
})

test.each([
  ['Escape', '{Escape}'],
  ['the cancel button', undefined],
])('leaving the editor with %s sends nothing', async (_label, key) => {
  const { session, dispatch } = fakeProjectsSession([project(ID, 'site')])
  renderProjects(session)
  await startRename('portal')
  if (key) await userEvent.keyboard(key)
  else await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('textbox', { name: 'Project name' })).toBeNull()
  expect(name()).toBe('site')
  expect(dispatch).not.toHaveBeenCalled()
})

test.each(['site', '   '])('the name %j is not sent', async (text) => {
  const { session, dispatch } = fakeProjectsSession([project(ID, 'site')])
  renderProjects(session)
  await startRename(text)
  await userEvent.keyboard('{Enter}')
  expect(dispatch).not.toHaveBeenCalled()
  expect(name()).toBe('site')
})

const dialog = () => screen.queryByRole('alertdialog')

test('removing asks first, and the project is gone at once after the answer', async () => {
  const outcome = Promise.withResolvers<unknown>()
  const { session, calls, confirm } = fakeProjectsSession([project(ID, 'site')], {
    handler: async () => outcome.promise,
  })
  renderProjects(session)
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(dialog()).toBeTruthy()
  expect(calls).toEqual([])
  expect(screen.getByTestId('project-row')).toBeTruthy()

  await userEvent.click(within(dialog()!).getByRole('button', { name: 'Remove' }))
  expect(calls).toEqual([{ name: 'project.remove', input: { projectId: ID } }])
  expect(screen.queryByTestId('project-row')).toBeNull()
  expect(dialog()).toBeNull()
  // The row is gone already, so the list is what says that the server has not answered.
  expect(busy()).toBe('true')

  await act(async () => {
    confirm({ remove: [ID] })
    outcome.resolve({ position: 2 })
  })
  expect(busy()).toBe('false')
  expect(screen.queryByTestId('project-row')).toBeNull()
  expect(screen.getByTestId('projects-empty')).toBeTruthy()
})

test('cancelling the question removes nothing', async () => {
  const { session, dispatch } = fakeProjectsSession([project(ID, 'site')])
  renderProjects(session)
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  await userEvent.click(within(dialog()!).getByRole('button', { name: 'Cancel' }))
  expect(dialog()).toBeNull()
  expect(dispatch).not.toHaveBeenCalled()
  expect(screen.getByTestId('project-row')).toBeTruthy()
})

test('a rejected removal brings the row back with the reason', async () => {
  const { session } = fakeProjectsSession([project(ID, 'site')], {
    handler: () => Promise.reject(new RpcCallError('rejected', 'No such project', { reason: 'x' })),
  })
  renderProjects(session)
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  await userEvent.click(within(dialog()!).getByRole('button', { name: 'Remove' }))

  const error = await screen.findByTestId('project-error')
  expect(within(screen.getByTestId('project-row')).getByRole('alert')).toBe(error)
  expect(name()).toBe('site')
})

test('refreshing sends the command for that project', async () => {
  const { session, calls } = fakeProjectsSession([project(ID, 'site')])
  renderProjects(session)
  await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
  await waitFor(() =>
    expect(calls).toEqual([{ name: 'project.refresh', input: { projectId: ID } }]),
  )
  expect(screen.queryByTestId('project-error')).toBeNull()
})

test('a rejected refresh is told at the row', async () => {
  const { session } = fakeProjectsSession([project(ID, 'site')], {
    handler: () => Promise.reject(new RpcCallError('rejected', 'Gone', { reason: 'x' })),
  })
  renderProjects(session)
  await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
  expect(await screen.findByTestId('project-error')).toBeTruthy()
})

test('the message at the row names the reason of the rejection', async () => {
  const { session } = fakeProjectsSession([project(ID, 'site')], {
    handler: () =>
      Promise.reject(
        new RpcCallError('rejected', 'No such project', { reason: 'project_not_found' }),
      ),
  })
  renderProjects(session)
  await startRename('portal')
  await userEvent.keyboard('{Enter}')
  expect((await screen.findByTestId('project-error')).textContent).toBe(
    'This project no longer exists.',
  )
})

test('the list stays busy until the last of several commands is answered', async () => {
  const outcomes = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()]
  let sent = 0
  const { session } = fakeProjectsSession([project(ID, 'site')], {
    handler: async () => outcomes[sent++]!.promise,
  })
  renderProjects(session)
  const refresh = screen.getByRole('button', { name: 'Check again' })
  await userEvent.click(refresh)
  await userEvent.click(refresh)

  await act(async () => outcomes[0]!.resolve({ position: 2 }))
  expect(busy()).toBe('true')
  await act(async () => outcomes[1]!.resolve({ position: 3 }))
  expect(busy()).toBe('false')
})
