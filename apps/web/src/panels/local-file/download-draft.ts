import { reviewComparisonFits } from '../agent/compare-review.ts'

/** The caller supplies only the active draft, never a file handle, source name or path. */
export function requestDraftDownload(text: string): boolean {
  if (!reviewComparisonFits(text) || text.includes('\0')) return false
  let url: string | undefined
  let timer: number | undefined
  const release = () => {
    if (url === undefined) return
    const address = url
    url = undefined
    URL.revokeObjectURL(address)
  }
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8', endings: 'transparent' })
    url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.download = 'braskit-draft.txt'
    link.href = url
    // Arm cleanup first: once the click returns, a local cleanup failure must never prompt a retry.
    timer = window.setTimeout(release, 0)
    link.click()
    return true
  } catch {
    release()
    if (timer !== undefined) window.clearTimeout(timer)
    return false
  }
}
