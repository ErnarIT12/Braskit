import type { RpcConnectionLifetime } from '@braskit/rpc'

export const DRAFT_CODING_CONNECTION_LIMIT = 256

export function createCodingAdmissionHistory() {
  const histories = new WeakMap<RpcConnectionLifetime, { sequence: number; ids: Set<string> }>()
  return {
    consume(owner: RpcConnectionLifetime, sequence: number, id: string): boolean {
      let record = histories.get(owner)
      if (!record) {
        record = { sequence: 0, ids: new Set() }
        histories.set(owner, record)
      }
      if (!Number.isSafeInteger(sequence) || sequence <= record.sequence) return false
      // Busy and otherwise refused attempts must never become automatic retries.
      record.sequence = sequence
      if (record.ids.size >= DRAFT_CODING_CONNECTION_LIMIT || record.ids.has(id)) return false
      record.ids.add(id)
      return true
    },
  }
}
export type CodingAdmissionHistory = ReturnType<typeof createCodingAdmissionHistory>
