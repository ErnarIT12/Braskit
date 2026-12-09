import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Input,
} from '@braskit/ui'
import { presetOrder, UserPreset } from '@braskit/workbench'
import { useWorkbench } from '@braskit/workbench/react'
import { CheckIcon, DownloadIcon, PencilIcon, Trash2Icon, UploadIcon, XIcon } from 'lucide-react'
import {
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

/** What a file of layouts may weigh; it is checked before the file is read. */
const MAX_IMPORT_BYTES = 1024 * 1024
const EXPORT_FILE = 'braskit-layouts.json'
const LayoutFile = z.array(UserPreset)

type ImportError = 'tooLarge' | 'unreadable' | 'notJson' | 'invalid'
type Transfer = { kind: 'error'; reason: ImportError } | { kind: 'imported'; count: number } | null

function downloadLayouts(presets: readonly UserPreset[]): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(presets, null, 2)], { type: 'application/json' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = EXPORT_FILE
  link.click()
  // The download starts after the click, so the address is freed afterwards.
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** Reads a file of layouts and checks all of it. */
async function readLayouts(
  file: File,
): Promise<{ ok: true; presets: UserPreset[] } | { ok: false; reason: ImportError }> {
  if (file.size > MAX_IMPORT_BYTES) return { ok: false, reason: 'tooLarge' }
  let text: string
  try {
    text = await file.text()
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'notJson' }
  }
  const parsed = LayoutFile.safeParse(json)
  return parsed.success ? { ok: true, presets: parsed.data } : { ok: false, reason: 'invalid' }
}

/** An id that is taken already, or repeats among the new layouts, becomes a new one. */
function withFreeIds(added: readonly UserPreset[], taken: readonly UserPreset[]): UserPreset[] {
  const used = new Set(taken.map(({ id }) => id))
  return added.map((preset) => {
    const id = used.has(preset.id) ? crypto.randomUUID() : preset.id
    used.add(id)
    return { ...preset, id }
  })
}

function LayoutRow(props: {
  preset: UserPreset
  onRename(name: string): void
  onRemove(): void
}): ReactElement {
  const { t } = useTranslation()
  const { preset } = props
  const [draft, setDraft] = useState<string | null>(null)

  function submit(event: FormEvent): void {
    event.preventDefault()
    const name = (draft ?? '').trim()
    setDraft(null)
    if (name !== '' && name !== preset.name) props.onRename(name)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    // The key closes the editor only, not a dialog or anything else around the panel.
    event.stopPropagation()
    setDraft(null)
  }

  return (
    <li
      className="flex flex-wrap items-center gap-(--bk-space-2) border-b border-border py-(--bk-space-2)"
      data-testid="preset-row"
      data-preset-id={preset.id}
    >
      {draft === null ? (
        <>
          <span className="min-w-0 flex-1 truncate text-sm" data-testid="preset-name">
            {preset.name}
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('common.rename')}
            title={t('common.rename')}
            onClick={() => setDraft(preset.name)}
          >
            <PencilIcon aria-hidden="true" />
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('common.remove')}
                title={t('common.remove')}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogTitle>
                {t('panel.settings.layouts.removeTitle', { name: preset.name })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t('panel.settings.layouts.removeHint')}
              </AlertDialogDescription>
              <div className="flex justify-end gap-(--bk-space-2)">
                <AlertDialogCancel asChild>
                  <Button variant="secondary">{t('common.cancel')}</Button>
                </AlertDialogCancel>
                <AlertDialogAction asChild>
                  <Button variant="danger" onClick={props.onRemove}>
                    {t('common.remove')}
                  </Button>
                </AlertDialogAction>
              </div>
            </AlertDialogContent>
          </AlertDialog>
        </>
      ) : (
        <form className="flex min-w-0 flex-1 gap-(--bk-space-2)" onSubmit={submit}>
          <Input
            autoFocus
            value={draft}
            maxLength={60}
            aria-label={t('panel.settings.layouts.nameLabel')}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <Button
            type="submit"
            variant="ghost"
            size="icon"
            aria-label={t('common.save')}
            title={t('common.save')}
          >
            <CheckIcon aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('common.cancel')}
            title={t('common.cancel')}
            onClick={() => setDraft(null)}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </form>
      )}
    </li>
  )
}

export function Layouts(): ReactElement {
  const { t } = useTranslation()
  const { presets, setUserPresets } = useWorkbench()
  const saved = presets.user
  const [transfer, setTransfer] = useState<Transfer>(null)
  const picker = useRef<HTMLInputElement>(null)
  const latest = useRef({ saved, setUserPresets })
  latest.current = { saved, setUserPresets }
  // The order of the palette and of the numbered slots.
  const ordered = useMemo(() => {
    const byId = new Map(saved.map((preset) => [preset.id, preset]))
    return presetOrder([], saved).flatMap(({ id }) => byId.get(id) ?? [])
  }, [saved])
  async function importFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.target
    const file = input.files?.[0]
    // Cleared, so that choosing the same file again is a change too.
    input.value = ''
    if (!file) return
    setTransfer(null)
    const result = await readLayouts(file)
    if (!result.ok) {
      setTransfer({ kind: 'error', reason: result.reason })
      return
    }
    // The list may have changed while the file was read.
    const { saved: current, setUserPresets: save } = latest.current
    if (result.presets.length > 0) save([...current, ...withFreeIds(result.presets, current)])
    setTransfer({ kind: 'imported', count: result.presets.length })
  }

  return (
    <section className="flex flex-col gap-(--bk-space-4)" aria-labelledby="settings-layouts">
      <div className="flex flex-wrap items-center justify-between gap-(--bk-space-3)">
        <h2 id="settings-layouts" className="text-base font-semibold">
          {t('panel.settings.layouts.title')}
        </h2>
        <div className="flex gap-(--bk-space-2)">
          <Button variant="secondary" onClick={() => picker.current?.click()}>
            <UploadIcon aria-hidden="true" />
            {t('panel.settings.layouts.import')}
          </Button>
          <Button
            variant="secondary"
            disabled={ordered.length === 0}
            onClick={() => downloadLayouts(ordered)}
          >
            <DownloadIcon aria-hidden="true" />
            {t('panel.settings.layouts.export')}
          </Button>
          <input
            ref={picker}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label={t('panel.settings.layouts.importLabel')}
            onChange={(event) => void importFile(event)}
          />
        </div>
      </div>
      <p role="status" className="min-h-5 text-sm text-muted">
        {transfer?.kind === 'imported'
          ? transfer.count > 0
            ? t('panel.settings.layouts.imported', { count: transfer.count })
            : t('panel.settings.layouts.importedNone')
          : ''}
      </p>
      {transfer?.kind === 'error' && (
        <p role="alert" className="text-sm text-error" data-testid="layouts-error">
          {t(`panel.settings.layouts.importErrors.${transfer.reason}`)}
        </p>
      )}
      {ordered.length === 0 ? (
        <p className="text-sm text-muted" data-testid="presets-empty">
          {t('panel.settings.layouts.empty')}
        </p>
      ) : (
        <ul className="flex flex-col">
          {ordered.map((preset) => (
            <LayoutRow
              key={preset.id}
              preset={preset}
              onRename={(name) =>
                setUserPresets(saved.map((item) => (item === preset ? { ...item, name } : item)))
              }
              onRemove={() => setUserPresets(saved.filter((item) => item !== preset))}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
