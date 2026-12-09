import { useId, type ComponentProps } from 'react'
import { cn } from '../lib/cn.ts'

/** The mark of the icon assets, inside the rounded square that clips it there. */
const MARK_PATH =
  'M 224.09 150.15 L 146.77 164.79 L 88.96 248.12 L 163.66 216.59 L 207.95 171.92 L 186.56 211.33 L 220.34 259.38 L 251.87 249.24 Z M 325.82 46.55 L 266.51 155.78 L 259.38 256.00 L 198.94 275.52 L 182.05 285.28 L 129.13 354.35 L 125.37 368.23 L 140.76 397.51 L 153.52 409.52 L 169.29 415.53 L 208.33 420.41 L 226.35 432.42 L 256.00 511.62 L 424.91 509.00 L 461.33 493.61 L 488.73 468.08 L 507.12 432.05 L 511.62 395.26 L 474.84 380.25 L 391.88 368.61 L 361.85 357.72 L 334.83 332.20 L 302.92 274.39 L 338.58 178.30 Z M 215.09 303.30 L 218.09 312.30 L 220.72 316.43 L 224.84 319.81 L 234.98 323.57 L 225.22 327.32 L 219.96 331.82 L 217.34 336.70 L 215.09 343.84 L 209.83 331.82 L 205.33 327.70 L 194.82 323.57 L 202.70 320.94 L 207.20 318.31 L 210.96 313.81 Z'

export type BraskitMarkProps = Omit<
  ComponentProps<'svg'>,
  'children' | 'fill' | 'height' | 'viewBox' | 'width'
> & {
  /** The width and height in pixels. */
  size?: number
}

/**
 * The Braskit mark, drawn in the current text color. It has no color of its own, so it takes the
 * one that surrounds it.
 */
export function BraskitMark({ size = 24, className, ...props }: BraskitMarkProps) {
  // Two marks on one page would otherwise share the clip path of the first.
  const clip = useId()
  return (
    <svg
      {...props}
      aria-hidden="true"
      className={cn('shrink-0', className)}
      fill="currentColor"
      height={size}
      viewBox="0 0 512 512"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id={clip}>
          <rect height="512" rx="111.62" width="512" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path d={MARK_PATH} fillRule="evenodd" />
      </g>
    </svg>
  )
}
