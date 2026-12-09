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
import { presetOrder, type UserPreset } from '@braskit/workbench'
import { useWorkbench } from '@braskit/workbench/react'
import { CheckIcon, PencilIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useMemo, useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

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
  // The order of the palette and of the numbered slots.
  const ordered = useMemo(() => {
    const byId = new Map(saved.map((preset) => [preset.id, preset]))
    return presetOrder([], saved).flatMap(({ id }) => byId.get(id) ?? [])
  }, [saved])
  return (
    <section className="flex flex-col gap-(--bk-space-4)" aria-labelledby="settings-layouts">
      <h2 id="settings-layouts" className="text-base font-semibold">
        {t('panel.settings.layouts.title')}
      </h2>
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
