import type { ComponentProps } from 'react'
import { cn } from '../lib/cn.ts'

export function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn(
        'inline-flex min-w-5 items-center justify-center rounded border border-border-strong bg-surface px-1 font-mono text-xs text-muted',
        className,
      )}
      {...props}
    />
  )
}
