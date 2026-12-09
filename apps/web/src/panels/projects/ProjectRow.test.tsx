import { RpcCallError } from '@braskit/client-core'
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { fakeProjectsSession, project } from './fake-session.ts'
import { renderProjects } from './render.tsx'

afterEach(cleanup)

const ID = '00000000-0000-4000-8000-000000000001'
const name = () => screen.getByTestId('project-name').textContent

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
  await startRename('portal')
  await userEvent.keyboard('{Enter}')

  // The command is still out.
  expect(calls).toEqual([{ name: 'project.rename', input: { projectId: ID, name: 'portal' } }])
  expect(name()).toBe('portal')
  expect(screen.queryByRole('textbox', { name: 'Project name' })).toBeNull()

  await act(async () => {
    confirm({ upsert: [project(ID, 'portal')] })
    outcome.resolve({ position: 2 })
  })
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
