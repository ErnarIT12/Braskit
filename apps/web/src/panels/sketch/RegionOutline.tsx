import type { SampleRegion } from './sample-region.ts'

export function RegionOutline({ region, draft }: { region: SampleRegion; draft?: boolean }) {
  return (
    <g aria-hidden="true" pointerEvents="none">
      <rect
        {...region}
        fill="none"
        className="stroke-bg"
        strokeWidth={5}
        vectorEffect="non-scaling-stroke"
      />
      <rect
        {...region}
        data-testid={draft ? 'sample-region-draft' : 'sample-region-selected'}
        fill="none"
        className="stroke-accent"
        strokeWidth={2}
        strokeDasharray={draft ? '5 4' : undefined}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  )
}
