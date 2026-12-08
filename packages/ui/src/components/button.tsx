import { cva } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '../lib/cn.ts'

const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-(--bk-space-2) rounded-(--bk-radius) font-medium whitespace-nowrap select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-accent text-accent-fg hover:opacity-90',
        secondary: 'border border-border-strong bg-surface text-fg hover:bg-surface-raised',
        ghost: 'text-fg hover:bg-surface-raised',
        danger: 'bg-error text-bg hover:opacity-90',
      },
      size: {
        sm: 'h-6 px-(--bk-space-2) text-xs',
        md: 'h-(--bk-row-height) px-(--bk-space-3) text-sm',
        icon: 'size-(--bk-row-height)',
      },
    },
    defaultVariants: { variant: 'default', size: 'md' },
  },
)

export type ButtonProps = ComponentProps<'button'> & {
  variant?: 'default' | 'secondary' | 'ghost' | 'danger' | undefined
  size?: 'sm' | 'md' | 'icon' | undefined
}

/** A button does not submit its form unless it is given `type="submit"`. */
export function Button({ className, variant, size, type = 'button', ...props }: ButtonProps) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  )
}
