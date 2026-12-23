import { HEIGHT, WIDTH } from './model.ts'

/** Geometry drawn here, not a browser window, imported image, or real page. */
export function SampleScreen({ label }: { label: string }) {
  return (
    <g aria-hidden="true" pointerEvents="none">
      <rect width={WIDTH} height={HEIGHT} className="fill-bg" />
      <rect
        x={35}
        y={42}
        width={1130}
        height={716}
        rx={26}
        className="fill-surface stroke-border"
        strokeWidth={4}
      />
      <path d="M36 160H1164M310 162V757" className="stroke-border" strokeWidth={4} />
      <text x={75} y={115} className="fill-fg" fontSize={40} fontWeight={600}>
        {label}
      </text>
      {[214, 290, 366, 442].map((y) => (
        <rect key={y} x={74} y={y} width={182} height={25} rx={10} className="fill-border" />
      ))}
      <rect
        x={360}
        y={210}
        width={740}
        height={116}
        rx={14}
        className="fill-bg stroke-border"
        strokeWidth={4}
      />
      <rect
        x={360}
        y={361}
        width={355}
        height={325}
        rx={14}
        className="fill-bg stroke-border"
        strokeWidth={4}
      />
      <rect
        x={746}
        y={361}
        width={354}
        height={325}
        rx={14}
        className="fill-bg stroke-border"
        strokeWidth={4}
      />
      <path d="M412 616l64-68 70 22 105-115" fill="none" className="stroke-muted" strokeWidth={9} />
      <path d="M810 432h225m-225 70h142m-142 70h180" className="stroke-muted" strokeWidth={9} />
    </g>
  )
}
