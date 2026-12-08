import { cva } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '../lib/cn.ts'

// The tone colors the outline only, so the label stays readable in every theme.
const badgeVariants = cva(
  'inline-flex items-center gap-(--bk-space-1) rounded-full border px-2 text-xs font-medium whitespace-nowrap text-fg',
  {
    variants: {
      tone: {
        neutral: 'border-border-strong',
        ok: 'border-ok',
        warn: 'border-warn',
        error: 'border-error',
        accent: 'border-accent',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
)

export type BadgeProps = ComponentProps<'span'> & {
  tone?: 'neutral' | 'ok' | 'warn' | 'error' | 'accent' | undefined
}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />
}
