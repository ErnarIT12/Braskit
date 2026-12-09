import { addProject } from '@braskit/contracts'
import { Button, Input } from '@braskit/ui'
import { FolderPlusIcon } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { useBridge, useSession } from '../../providers.tsx'
import { addRequests } from './add-request.ts'
import { projectErrorKey, type ProjectErrorKey } from './errors.ts'

/**
 * The desktop app asks for a folder with its own dialog. A browser cannot see the disk of the
 * server, so it takes the path as text.
 */
export function AddProject(): ReactElement {
  const { t } = useTranslation()
  const session = useSession()
  const bridge = useBridge()
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ProjectErrorKey | null>(null)
  const field = useRef<HTMLInputElement>(null)

  /** True when the command went through. */
  async function send(folder: string): Promise<boolean> {
    try {
      await session.dispatch(addProject, { path: folder })
      return true
    } catch (cause) {
      setError(projectErrorKey(cause))
      return false
    }
  }

  async function pick(): Promise<void> {
    if (!bridge || busy) return
    setBusy(true)
    setError(null)
    try {
      // A cancelled dialog answers null and changes nothing.
      const folder = await bridge.dialog.pickFolder().catch((cause: unknown) => {
        setError(projectErrorKey(cause))
        return null
      })
      if (folder !== null) await send(folder)
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const folder = path.trim()
    if (!folder || busy) return
    setBusy(true)
    setError(null)
    try {
      if (await send(folder)) setPath('')
    } finally {
      setBusy(false)
    }
  }

  // A command asks for this from outside: the same as pressing the button.
  const requested = useStore(addRequests, (state) => state.pending)
  const start = () => (bridge ? void pick() : field.current?.focus())
  const latestStart = useRef(start)
  latestStart.current = start
  useEffect(() => {
    if (!requested) return
    addRequests.setState({ pending: false })
    latestStart.current()
  }, [requested])

  return (
    <div className="flex flex-col gap-(--bk-space-2) border-b border-border p-(--bk-space-3)">
      {bridge ? (
        <div>
          <Button variant="secondary" disabled={busy} onClick={() => void pick()}>
            <FolderPlusIcon aria-hidden="true" />
            {t('panel.projects.add')}
          </Button>
        </div>
      ) : (
        <form className="flex gap-(--bk-space-2)" onSubmit={(event) => void submit(event)}>
          <Input
            ref={field}
            value={path}
            disabled={busy}
            aria-label={t('panel.projects.pathLabel')}
            placeholder={t('panel.projects.pathPlaceholder')}
            onChange={(event) => setPath(event.target.value)}
          />
          <Button type="submit" disabled={busy || path.trim() === ''}>
            {t('common.add')}
          </Button>
        </form>
      )}
      {error !== null && (
        <p role="alert" className="text-sm text-error">
          {t(error)}
        </p>
      )}
    </div>
  )
}
