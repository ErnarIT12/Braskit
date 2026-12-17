import { ProjectId } from '@braskit/contracts'
import type { ClientStorage } from '@braskit/workbench'

export function projectLayoutStorage(storage: ClientStorage) {
  const closing = new Map<string, Promise<void>>()
  return (projectId: string | null) => {
    const owner =
      projectId === null
        ? 'layout.main'
        : 'layout.project.' + ProjectId.parse(projectId).toLowerCase()
    const keyFor = (key: string) =>
      key === 'layout.main' ? owner : key === 'layout.main.unrestored' ? owner + '.unrestored' : key
    return {
      storage: {
        async get(key: string) {
          if (key === 'layout.main') await closing.get(owner)
          return storage.get(keyFor(key))
        },
        set: (key: string, value: unknown) => storage.set(keyFor(key), value),
      },
      settle(done: Promise<void>) {
        // A rapid revisit may dispose a controller that has not restored yet. Its
        // empty flush must not replace the older, still-running save barrier.
        const pending = Promise.allSettled([closing.get(owner), done]).then(() => {})
        closing.set(owner, pending)
        void pending.then(() => {
          if (closing.get(owner) === pending) closing.delete(owner)
        })
      },
    }
  }
}
