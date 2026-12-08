import { z } from 'zod'
import { createStore, type StoreApi } from 'zustand/vanilla'

export const ClientSettings = z.object({
  theme: z.enum(['system', 'dark', 'light']).default('system'),
  density: z.enum(['comfortable', 'compact']).default('comfortable'),
  /** Null follows the language of the operating system. */
  language: z.enum(['en', 'ru']).nullable().default(null),
  keybindings: z.array(z.object({ command: z.string(), key: z.string().nullable() })).default([]),
  recentCommands: z.array(z.string()).max(10).default([]),
})
export type ClientSettings = z.infer<typeof ClientSettings>

/** Never throws: a field that is wrong gets its default and the others are kept. */
export function parseSettings(raw: unknown): ClientSettings {
  const saved = z.record(z.string(), z.unknown()).safeParse(raw).data ?? {}
  const valid = Object.entries(ClientSettings.shape).filter(
    ([name, field]) => field.safeParse(saved[name]).success,
  )
  return ClientSettings.parse(Object.fromEntries(valid.map(([name]) => [name, saved[name]])))
}

export function createSettingsStore(
  initial: ClientSettings,
  writer: { schedule(value: unknown): void },
): StoreApi<ClientSettings> & { update(patch: Partial<ClientSettings>): void } {
  const store = createStore<ClientSettings>()(() => initial)
  return Object.assign(store, {
    update(patch: Partial<ClientSettings>) {
      store.setState(patch)
      writer.schedule(store.getState())
    },
  })
}
