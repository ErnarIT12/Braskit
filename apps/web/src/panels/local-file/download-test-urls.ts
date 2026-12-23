import { vi } from 'vitest'

/** Keep the URL constructor and avoid relying on jsdom's optional object URL methods. */
export function stubDraftUrls() {
  const create = vi.fn<typeof URL.createObjectURL>()
  const revoke = vi.fn<typeof URL.revokeObjectURL>()
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: create,
      revokeObjectURL: revoke,
    }),
  )
  return { create, revoke }
}
