import { Dialog as DialogPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '../lib/cn.ts'

export const dialogOverlayClass = 'fixed inset-0 z-50 bg-bg/70'
export const dialogContentClass =
  'fixed top-1/2 left-1/2 z-50 grid max-h-5/6 w-11/12 max-w-lg -translate-x-1/2 -translate-y-1/2 gap-(--bk-space-3) overflow-y-auto rounded-(--bk-radius) border border-border-strong bg-surface p-(--bk-space-5) text-fg shadow-lg'
export const dialogTitleClass = 'text-base font-semibold'
export const dialogDescriptionClass = 'text-sm text-muted'

export const Dialog = DialogPrimitive.Root
/** Focus returns here when the dialog closes. */
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close

export function DialogContent({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className={dialogOverlayClass} />
      <DialogPrimitive.Content className={cn(dialogContentClass, className)} {...props} />
    </DialogPrimitive.Portal>
  )
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn(dialogTitleClass, className)} {...props} />
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description className={cn(dialogDescriptionClass, className)} {...props} />
  )
}
