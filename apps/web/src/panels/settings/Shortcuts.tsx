import { Button, cn, Kbd } from '@braskit/ui'
import {
  chordFromEvent,
  formatChord,
  serializeChord,
  type KeybindingOverride,
} from '@braskit/workbench'
import { useWorkbench } from '@braskit/workbench/react'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'

const withOverride = (
  list: readonly KeybindingOverride[],
  command: string,
  key: string,
): KeybindingOverride[] => [...list.filter((item) => item.command !== command), { command, key }]

export function Shortcuts(): ReactElement {
  const { t, i18n } = useTranslation()
  const { settings, commands, keybindings, platform } = useWorkbench()
  const { keybindings: overrides } = useStore(settings)
  const [recording, setRecording] = useState<string | null>(null)
  const [outcome, setOutcome] = useState('')
  const buttons = useRef(new Map<string, HTMLButtonElement>())

  const rows = useMemo(() => {
    const collator = new Intl.Collator(i18n.language, { sensitivity: 'base' })
    return commands
      .map((command) => ({ id: command.id, title: command.title(t) }))
      .sort((a, b) => collator.compare(a.title, b.title) || (a.id < b.id ? -1 : 1))
  }, [commands, t, i18n.language])
  const titleOf = (id: string) => rows.find((row) => row.id === id)?.title ?? id

  // While a shortcut is recorded, every key press belongs to the recording. The workbench listens
  // on the document in the capture phase, and the window is ahead of the document, so this
  // listener is the first to see the key and keeps it from there. A popout has a window of its
  // own, so the window is the one of the button that asked.
  useEffect(() => {
    if (recording === null) return
    const win = buttons.current.get(recording)?.ownerDocument.defaultView ?? window
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat) return
      if (event.key === 'Escape') {
        setRecording(null)
        setOutcome('')
        return
      }
      // A modifier alone, AltGr and the keys of an input method do not make a shortcut.
      const chord = chordFromEvent(event)
      if (!chord) return
      settings.update({
        keybindings: withOverride(
          settings.getState().keybindings,
          recording,
          serializeChord(chord),
        ),
      })
      setRecording(null)
      setOutcome(
        t('panel.settings.shortcuts.assigned', {
          command: titleOf(recording),
          shortcut: formatChord(chord, platform),
        }),
      )
    }
    win.addEventListener('keydown', onKeyDown, true)
    return () => win.removeEventListener('keydown', onKeyDown, true)
  }, [recording, settings, platform, t, rows])

  const reset = (id: string) => {
    settings.update({
      keybindings: settings.getState().keybindings.filter((o) => o.command !== id),
    })
    setOutcome(t('panel.settings.shortcuts.resetDone', { command: titleOf(id) }))
  }

  return (
    <section className="flex flex-col gap-(--bk-space-4)" aria-labelledby="settings-shortcuts">
      <div className="flex flex-wrap items-center justify-between gap-(--bk-space-3)">
        <h2 id="settings-shortcuts" className="text-base font-semibold">
          {t('panel.settings.shortcuts.title')}
        </h2>
        <Button
          variant="secondary"
          disabled={overrides.length === 0}
          onClick={() => {
            settings.update({ keybindings: [] })
            setOutcome(t('panel.settings.shortcuts.resetAllDone'))
          }}
        >
          {t('panel.settings.shortcuts.resetAll')}
        </Button>
      </div>
      <p role="status" className="min-h-5 text-sm text-muted">
        {recording === null
          ? outcome
          : t('panel.settings.shortcuts.recording', { command: titleOf(recording) })}
      </p>
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">{t('panel.settings.shortcuts.title')}</caption>
        <thead>
          <tr className="border-b border-border-strong text-muted">
            <th scope="col" className="py-(--bk-space-2) pr-(--bk-space-3) font-medium">
              {t('panel.settings.shortcuts.command')}
            </th>
            <th scope="col" className="py-(--bk-space-2) pr-(--bk-space-3) font-medium">
              {t('panel.settings.shortcuts.shortcut')}
            </th>
            <th scope="col" className="py-(--bk-space-2) font-medium">
              {t('panel.settings.shortcuts.actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ id, title }) => {
            const chords = keybindings.bindings.filter((binding) => binding.command === id)
            const others = new Set(
              keybindings.conflicts
                .filter((conflict) => conflict.commands.includes(id))
                .flatMap((conflict) => conflict.commands)
                .filter((other) => other !== id),
            )
            const isRecording = recording === id
            return (
              <tr
                key={id}
                className={cn('border-b border-border align-top', others.size > 0 && 'bg-surface')}
                data-testid="shortcut-row"
                data-command={id}
                data-conflict={others.size > 0}
              >
                <th scope="row" className="py-(--bk-space-2) pr-(--bk-space-3) font-normal">
                  {title}
                </th>
                <td className="py-(--bk-space-2) pr-(--bk-space-3)">
                  <div className="flex flex-wrap items-center gap-(--bk-space-2)">
                    {chords.length > 0 ? (
                      chords.map((binding) => (
                        <Kbd key={serializeChord(binding.chord)}>
                          {formatChord(binding.chord, platform)}
                        </Kbd>
                      ))
                    ) : (
                      <span className="text-xs text-muted">
                        {t('panel.settings.shortcuts.none')}
                      </span>
                    )}
                  </div>
                  {others.size > 0 && (
                    <p className="mt-(--bk-space-1) text-xs text-warn">
                      {t('panel.settings.shortcuts.conflict', {
                        commands: [...others].map(titleOf).join(', '),
                      })}
                    </p>
                  )}
                </td>
                <td className="py-(--bk-space-2)">
                  <div className="flex flex-wrap gap-(--bk-space-2)">
                    <Button
                      ref={(element) => {
                        if (element) buttons.current.set(id, element)
                        else buttons.current.delete(id)
                      }}
                      variant="secondary"
                      size="sm"
                      aria-pressed={isRecording}
                      aria-label={t('panel.settings.shortcuts.changeFor', { command: title })}
                      onClick={() => {
                        setOutcome('')
                        setRecording(isRecording ? null : id)
                      }}
                      onBlur={() => setRecording((current) => (current === id ? null : current))}
                    >
                      {isRecording
                        ? t('panel.settings.shortcuts.pressKeys')
                        : t('panel.settings.shortcuts.change')}
                    </Button>
                    {overrides.some((override) => override.command === id) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t('panel.settings.shortcuts.resetFor', { command: title })}
                        onClick={() => reset(id)}
                      >
                        {t('common.reset')}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}
