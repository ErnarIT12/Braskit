import type { StorageRead } from '@braskit/contracts'
import type { ClientStorage } from '@braskit/workbench'
import { expect, test, vi } from 'vitest'
import { projectLayoutStorage } from './project-layout-storage.ts'

const a = '00000000-0000-4000-8000-000000000001'
const b = '00000000-0000-4000-8000-000000000002'

function fixture() {
  const found = new Map<string, unknown>()
  const disk: ClientStorage = {
    get: vi.fn(async (key: string): Promise<StorageRead> =>
      found.has(key) ? { kind: 'value', value: found.get(key) } : { kind: 'missing' },
    ),
    set: vi.fn(async (key, value) => {
      found.set(key, value)
    }),
  }
  return { disk, scope: projectLayoutStorage(disk) }
}

test('isolates layouts and recovery copies by validated project ID, not project label or path', async () => {
  const { disk, scope } = fixture()
  await scope(a).storage.set('layout.main', { tabs: ['agent'] })
  await scope(b).storage.set('layout.main', { tabs: ['settings'] })
  await scope(a).storage.set('layout.main.unrestored', { tabs: ['copy'] })
  await scope(b).storage.set('presets', [])
  expect(await scope(a).storage.get('layout.main')).toEqual({
    kind: 'value',
    value: { tabs: ['agent'] },
  })
  expect(await scope(b).storage.get('layout.main')).toEqual({
    kind: 'value',
    value: { tabs: ['settings'] },
  })
  expect(await scope(null).storage.get('layout.main')).toEqual({ kind: 'missing' })
  expect(disk.set).toHaveBeenCalledWith('layout.project.' + a + '.unrestored', { tabs: ['copy'] })
  expect(disk.set).toHaveBeenCalledWith('presets', [])
  expect(() => scope('../project-folder')).toThrow()
})

test('a rapid unfinished visit does not lose an older save; other keys do not wait', async () => {
  const { disk, scope } = fixture()
  const oldA = scope(a)
  const write = Promise.withResolvers<void>()
  oldA.settle(write.promise)
  const briefA = scope(a)
  briefA.settle(Promise.resolve())
  const reverted = scope(a).storage.get('layout.main')
  expect(await scope(b).storage.get('layout.main')).toEqual({ kind: 'missing' })
  expect(disk.get).not.toHaveBeenCalledWith('layout.project.' + a)
  await oldA.storage.set('layout.main', { tabs: ['agent'] })
  write.resolve()
  expect(await reverted).toEqual({ kind: 'value', value: { tabs: ['agent'] } })
})
