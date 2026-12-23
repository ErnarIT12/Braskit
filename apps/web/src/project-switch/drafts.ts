// No contents, file/session identifiers, storage, callbacks into editors or server calls.
export function createDraftMarkers() {
  const owners = new Set<symbol>()
  let revision = {}
  return {
    hold() {
      const token = Symbol()
      owners.add(token)
      revision = {}
      return () => {
        if (owners.delete(token)) revision = {}
      }
    },
    current() {
      return owners.size > 0 ? revision : null
    },
  }
}
export type DraftMarkers = ReturnType<typeof createDraftMarkers>
