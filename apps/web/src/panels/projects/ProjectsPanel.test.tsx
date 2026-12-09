import type { Project } from '@braskit/contracts'
import { act, cleanup, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { fakeProjectsSession, project } from './fake-session.ts'
import { renderProjects } from './render.tsx'

afterEach(cleanup)

const rows = () => screen.queryAllByTestId('project-row')
const names = () =>
  rows().map((row) => row.querySelector('[data-testid="project-name"]')!.textContent)

test('lists the projects by name, ignoring case', () => {
  const { session } = fakeProjectsSession([
    project('00000000-0000-4000-8000-000000000001', 'beta'),
    project('00000000-0000-4000-8000-000000000002', 'Alpha'),
    project('00000000-0000-4000-8000-000000000003', 'charlie'),
  ])
  renderProjects(session)
  expect(names()).toEqual(['Alpha', 'beta', 'charlie'])
})

test('sorts with the rules of the interface language', () => {
  // In Russian "\u0451" sorts with "\u0435", before "\u0436"; by code point it would come last.
  const { session } = fakeProjectsSession([
    project('00000000-0000-4000-8000-000000000001', '\u044f\u043c\u0430'),
    project('00000000-0000-4000-8000-000000000002', '\u0436\u0443\u043a'),
    project('00000000-0000-4000-8000-000000000003', '\u0451\u043b\u043a\u0430'),
  ])
  renderProjects(session, { language: 'ru' })
  expect(names()).toEqual(['\u0451\u043b\u043a\u0430', '\u0436\u0443\u043a', '\u044f\u043c\u0430'])
})

test('shows the path, the check status and the git mark of each project', () => {
  const inspection = (status: Project['inspection']['status'], isGitRepo = false) => ({
    status,
    isGitRepo,
    inspectedAt: null,
  })
  const { session } = fakeProjectsSession([
    project('00000000-0000-4000-8000-000000000001', 'a', { inspection: inspection('ok', true) }),
    project('00000000-0000-4000-8000-000000000002', 'b', { inspection: inspection('pending') }),
    project('00000000-0000-4000-8000-000000000003', 'c', { inspection: inspection('missing') }),
    project('00000000-0000-4000-8000-000000000004', 'd', {
      inspection: inspection('not_directory'),
    }),
    project('00000000-0000-4000-8000-000000000005', 'e', { inspection: inspection('error') }),
  ])
  renderProjects(session)
  expect(rows().map((row) => row.dataset.inspection)).toEqual([
    'ok',
    'pending',
    'missing',
    'not_directory',
    'error',
  ])
  const [first, second, third, fourth, fifth] = rows() as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ]
  expect(within(first).getByText('C:\\work\\a')).toBeTruthy()
  expect(within(first).getByText('Ready')).toBeTruthy()
  expect(within(first).getByText('Git')).toBeTruthy()
  expect(within(second).getByText('Checking\u2026')).toBeTruthy()
  expect(within(second).queryByText('Git')).toBeNull()
  expect(within(third).getByText('Folder not found')).toBeTruthy()
  expect(within(fourth).getByText('Not a folder')).toBeTruthy()
  expect(within(fifth).getByText('Cannot be checked')).toBeTruthy()
})

test('says so when there are no projects', () => {
  const { session } = fakeProjectsSession([])
  renderProjects(session)
  expect(rows()).toEqual([])
  expect(screen.getByTestId('projects-empty')).toBeTruthy()
})

test('shows no empty state while the list is still loading', () => {
  const { session } = fakeProjectsSession([], { status: 'loading' })
  renderProjects(session)
  expect(screen.queryByTestId('projects-empty')).toBeNull()
  expect(screen.getByTestId('projects-loading')).toBeTruthy()
})

test('dims the list and says there is no connection while the data is stale', () => {
  const { session, store } = fakeProjectsSession([
    project('00000000-0000-4000-8000-000000000001', 'alpha'),
  ])
  renderProjects(session)
  const list = screen.getByTestId('projects-list')
  expect(list.dataset.stale).toBe('false')
  expect(screen.queryByText('No connection')).toBeNull()

  act(() => store.setState({ status: 'stale' }))
  expect(list.dataset.stale).toBe('true')
  expect(screen.getByText('No connection')).toBeTruthy()
  expect(names()).toEqual(['alpha'])

  act(() => store.setState({ status: 'ready' }))
  expect(list.dataset.stale).toBe('false')
  expect(screen.queryByText('No connection')).toBeNull()
})

test('follows the collection when projects come and go', () => {
  const { session, confirm } = fakeProjectsSession([
    project('00000000-0000-4000-8000-000000000001', 'alpha'),
  ])
  renderProjects(session)
  act(() => confirm({ upsert: [project('00000000-0000-4000-8000-000000000002', 'Aardvark')] }))
  expect(names()).toEqual(['Aardvark', 'alpha'])
  act(() => confirm({ remove: ['00000000-0000-4000-8000-000000000001'] }))
  expect(names()).toEqual(['Aardvark'])
})
