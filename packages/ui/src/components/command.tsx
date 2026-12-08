import { Command as CommandPrimitive } from 'cmdk'
import { SearchIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '../lib/cn.ts'

export function Command({ className, ...props }: ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      className={cn(
        'flex size-full flex-col overflow-hidden rounded-(--bk-radius) bg-surface text-fg',
        className,
      )}
      {...props}
    />
  )
}

export function CommandInput({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Input>) {
  // Focus stays in this field while the list is used, so the divider below it shows focus.
  return (
    <div className="flex items-center gap-(--bk-space-2) border-b border-border px-(--bk-space-3) focus-within:border-focus">
      <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <CommandPrimitive.Input
        className={cn(
          'h-(--bk-row-height) w-full bg-transparent text-sm outline-hidden placeholder:text-muted disabled:opacity-50',
          className,
        )}
        {...props}
      />
    </div>
  )
}

export function CommandList({ className, ...props }: ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      className={cn('max-h-80 overflow-x-hidden overflow-y-auto p-(--bk-space-1)', className)}
      {...props}
    />
  )
}

export function CommandEmpty({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      className={cn('py-(--bk-space-5) text-center text-sm text-muted', className)}
      {...props}
    />
  )
}

export function CommandGroup({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      className={cn(
        '[&_[cmdk-group-heading]]:px-(--bk-space-2) [&_[cmdk-group-heading]]:py-(--bk-space-1) [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted',
        className,
      )}
      {...props}
    />
  )
}

export function CommandItem({ className, ...props }: ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      className={cn(
        'flex min-h-(--bk-row-height) cursor-default items-center gap-(--bk-space-2) rounded-(--bk-radius) px-(--bk-space-2) text-sm select-none data-[disabled=true]:opacity-50 data-[selected=true]:bg-surface-raised [&_svg]:size-4 [&_svg]:shrink-0',
        className,
      )}
      {...props}
    />
  )
}

export function CommandShortcut({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      className={cn('ml-auto pl-(--bk-space-3) font-mono text-xs text-muted', className)}
      {...props}
    />
  )
}
