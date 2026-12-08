import type { ComponentProps } from 'react'
import { cn } from '../lib/cn.ts'

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        'h-(--bk-row-height) w-full min-w-0 rounded-(--bk-radius) border border-border-strong bg-bg px-(--bk-space-3) text-sm text-fg placeholder:text-muted disabled:opacity-50 aria-invalid:border-error',
        className,
      )}
      {...props}
    />
  )
}
