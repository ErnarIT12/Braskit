import { reviewComparisonFits } from '../agent/compare-review.ts'
import type { LocalFile, State } from './local-draft-state.ts'
import { DEFAULT_DRAFT_COPY_NAME, validDraftCopyName } from './draft-copy-name.ts'

export type DraftDownloadApproval = { permits(): boolean; current(): boolean }
const unscoped: DraftDownloadApproval = { permits: () => true, current: () => true }

/** A UTF-8 text copy and basename suggestion only; no source handle, path or native save location. */
export function requestDraftDownload(
  text: string,
  name = DEFAULT_DRAFT_COPY_NAME,
  approval = unscoped,
): boolean {
  if (
    !reviewComparisonFits(text) ||
    !text.isWellFormed() ||
    text.includes('\0') ||
    !validDraftCopyName(name) ||
    (name !== DEFAULT_DRAFT_COPY_NAME && approval === unscoped)
  )
    return false
  let url: string | undefined, timer: number | undefined
  let revoke: typeof URL.revokeObjectURL | undefined
  let urlOwner: typeof URL | undefined
  const release = () => {
    if (url === undefined) return
    const address = url
    url = undefined
    try {
      if (revoke && urlOwner) Reflect.apply(revoke, urlOwner, [address])
    } catch {
      /* no retry */
    }
  }
  const abort = () => {
    release()
    if (timer !== undefined) {
      try {
        window.clearTimeout(timer)
      } catch {
        /* already released */
      }
    }
    return false
  }
  try {
    if (!approval.permits() || !approval.current()) return false
    urlOwner = URL
    revoke = urlOwner.revokeObjectURL
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8', endings: 'transparent' })
    url = urlOwner.createObjectURL(blob)
    if (typeof url !== 'string' || !url.startsWith('blob:')) return abort()
    const link = document.createElement('a')
    if (!(link instanceof HTMLAnchorElement)) return abort()
    link.download = name
    link.href = url
    const click = link.click,
      attr = Element.prototype.getAttribute,
      names = Element.prototype.getAttributeNames
    const documentOf = Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument')?.get
    const connected = Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected')?.get
    const address = url
    timer = window.setTimeout(release, 0)
    // All host getters and URL/DOM setup precede the final authority and native control proof.
    if (
      !documentOf ||
      !connected ||
      typeof click !== 'function' ||
      !approval.permits() ||
      url !== address ||
      Reflect.apply(documentOf, link, []) !== window.document ||
      Reflect.apply(connected, link, []) !== false ||
      (Reflect.apply(names, link, []) as string[]).some(
        (name) => name !== 'href' && name !== 'download',
      ) ||
      Reflect.apply(attr, link, ['download']) !== name ||
      Reflect.apply(attr, link, ['href']) !== address ||
      !approval.current()
    )
      return abort()
    Reflect.apply(click, link, [])
    return true
  } catch {
    return abort()
  }
}

// Do not overwrite a newer local file or discard a comparison just because the copy was requested.
export function reportFixedDraftDownload(
  current: State | null,
  owner: object,
  file: LocalFile | null,
  ok: boolean,
): State | null {
  if (!current || !file || current.owner !== owner || current.files[current.index] !== file)
    return current
  if (!ok) return { ...current, status: 'downloadFailed' }
  return current.status === 'downloadFailed' ? { ...current, status: 'idle' } : current
}
