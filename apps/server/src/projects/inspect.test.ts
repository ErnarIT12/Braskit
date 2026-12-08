import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectEvents } from '@braskit/contracts'
import { PROJECT_COMMANDS } from '@braskit/core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { inspectProjectHandler } from './inspect.ts'

const projectId = '8f6c1e0a-3b2d-4c5e-9f1a-2b3c4d5e6f70'
let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'braskit-'))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const context = { effectId: 1, attempt: 1, cancel: { cancelled: false, onCancel: () => {} } }
// The single command the handler reports, checked against the schema the core applies to it.
async function inspect(path: string) {
  const commands = await inspectProjectHandler.run({ projectId, path }, context)
  expect(commands.map((command) => command.type)).toEqual([PROJECT_COMMANDS.completeInspection])
  return ProjectEvents['project.inspected'].data.parse(commands[0]?.payload)
}
async function folder(name: string) {
  const path = join(root, name)
  await mkdir(path)
  return path
}

test('recognizes a repository with a .git directory', async () => {
  const path = await folder('repository')
  await mkdir(join(path, '.git'))
  expect(await inspect(path)).toEqual({ projectId, status: 'ok', isGitRepo: true })
})

test('recognizes a worktree with a .git file', async () => {
  const path = await folder('worktree')
  await writeFile(join(path, '.git'), 'gitdir: elsewhere\n')
  expect(await inspect(path)).toEqual({ projectId, status: 'ok', isGitRepo: true })
})

test('accepts a folder without git', async () => {
  const path = await folder('plain \u0442\u0435\u0441\u0442')
  expect(await inspect(path)).toEqual({ projectId, status: 'ok', isGitRepo: false })
})

test('reports a folder that was deleted', async () => {
  const path = await folder('deleted')
  await rm(path, { recursive: true })
  expect(await inspect(path)).toEqual({ projectId, status: 'missing', isGitRepo: false })
})

test('reports a path that became a file', async () => {
  const path = join(root, 'file')
  await writeFile(path, '')
  expect(await inspect(path)).toEqual({ projectId, status: 'not_directory', isGitRepo: false })
})

test('names the system code when the folder cannot be read', async () => {
  const result = await inspect(join(root, 'a\0b'))
  expect(result).toMatchObject({ status: 'error', isGitRepo: false })
  expect(result.message).toContain('ERR_INVALID_ARG_VALUE')
})

test.each([
  {
    name: 'failed',
    commands: () => inspectProjectHandler.onFailed?.({ projectId, path: 'x' }, 'boom'),
    message: 'Inspection failed',
  },
  {
    name: 'interrupted',
    commands: () => inspectProjectHandler.onAbandoned?.({ projectId, path: 'x' }),
    message: 'Inspection was interrupted',
  },
])('closes an inspection that $name', ({ commands, message }) => {
  expect(commands()).toEqual([
    {
      type: PROJECT_COMMANDS.completeInspection,
      payload: { projectId, status: 'error', isGitRepo: false, message },
    },
  ])
})

test('has nothing to report for a payload it cannot read', async () => {
  expect(inspectProjectHandler.onFailed?.({ path: 'x' }, 'boom')).toEqual([])
  expect(inspectProjectHandler.onAbandoned?.(null)).toEqual([])
  await expect(inspectProjectHandler.run({ projectId }, context)).rejects.toThrow()
})
