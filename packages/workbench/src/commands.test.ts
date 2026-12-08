import { createI18n } from '@braskit/i18n'
import { expect, test, vi } from 'vitest'
import {
  createCommandRegistry,
  defineCommand,
  type CommandContext,
  type WorkbenchApi,
} from './commands.ts'

const ctx: CommandContext = {
  workbench: {} as WorkbenchApi,
  t: createI18n('en').getFixedT('en'),
  services: {},
}
const command = (id: string, extra: Partial<Parameters<typeof defineCommand>[0]> = {}) =>
  defineCommand({ id, title: () => id, run: () => {}, ...extra })

test('looks up and lists commands in registration order', () => {
  const [first, second] = [command('b'), command('a')]
  const registry = createCommandRegistry([first, second])

  expect(registry.get('a')).toBe(second)
  expect(registry.get('missing')).toBeUndefined()
  expect(registry.list()).toEqual([first, second])
})

test('rejects a repeated id', () => {
  expect(() => createCommandRegistry([command('a'), command('a')])).toThrow('a')
})

test('runs a command and waits for it', async () => {
  let finished = false
  const run = vi.fn(async () => {
    await Promise.resolve()
    finished = true
  })
  const registry = createCommandRegistry([command('a', { run })])

  await expect(registry.run('a', ctx)).resolves.toBe(true)
  expect(run).toHaveBeenCalledWith(ctx)
  expect(finished).toBe(true)
})

test('reports that an unknown command did not run', async () => {
  await expect(createCommandRegistry([]).run('missing', ctx)).resolves.toBe(false)
})

test('does not run a command that is unavailable', async () => {
  const run = vi.fn()
  const registry = createCommandRegistry([command('a', { run, when: () => false })])

  await expect(registry.run('a', ctx)).resolves.toBe(false)
  expect(run).not.toHaveBeenCalled()
})
