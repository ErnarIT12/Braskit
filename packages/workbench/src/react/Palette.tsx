import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  Dialog,
  DialogContent,
  DialogTitle,
} from '@braskit/ui'
import { useRef, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { PaletteItem } from '../palette.ts'
import { useFocusReturn } from './PromptDialog.tsx'

export type PaletteProps = {
  items: readonly PaletteItem[]
  documents: readonly Document[]
  /** Called after the palette has closed and focus is back where it was. */
  onRun(item: PaletteItem): void
  onClose(): void
}

/** The command palette. Mount it to open it, unmount it to close it. */
export function Palette({ items, documents, onRun, onClose }: PaletteProps): ReactElement {
  const { t } = useTranslation()
  const restoreFocus = useFocusReturn(documents)
  const chosen = useRef<PaletteItem | null>(null)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="top-1/4 translate-y-0 gap-0 overflow-hidden p-0"
        data-testid="palette"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // Focus goes back first, so that a command which moves focus has the last word.
          restoreFocus()
          const item = chosen.current
          chosen.current = null
          if (item) onRun(item)
        }}
      >
        <DialogTitle className="sr-only">{t('workbench.palette.title')}</DialogTitle>
        <Command label={t('workbench.palette.title')}>
          <CommandInput placeholder={t('workbench.palette.placeholder')} />
          <CommandList>
            <CommandEmpty>{t('workbench.palette.empty')}</CommandEmpty>
            {items.map((item) => (
              <CommandItem
                key={item.id}
                value={item.id}
                keywords={item.category ? [item.title, item.category] : [item.title]}
                data-kind={item.kind}
                onSelect={() => {
                  chosen.current = item
                  onClose()
                }}
              >
                <span>{item.title}</span>
                {item.keybinding && <CommandShortcut>{item.keybinding}</CommandShortcut>}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
