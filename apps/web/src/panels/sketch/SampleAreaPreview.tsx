import { Button } from '@braskit/ui'
import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { readLocalPng, type PngSize } from './local-png.ts'
import { boardPoint, HEIGHT, WIDTH, type Point } from './model.ts'
import {
  acceptedSampleRegion,
  clampSamplePoint,
  fitSampleImage,
  pointInSample,
  SAMPLE_BOUNDS,
  sampleRegion,
  sourceRegionSize,
  type SampleRegion,
} from './sample-region.ts'

const CONTROL = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'
type ImageStatus = 'loading' | 'ready' | 'invalid' | 'tooLarge' | 'busy'
type Source = { size: PngSize; bounds: SampleRegion }

const CENTER: Point = { x: WIDTH / 2, y: HEIGHT / 2 }
const DIRECTIONS = new Map<string, Point>([
  ['ArrowLeft', { x: -1, y: 0 }],
  ['ArrowRight', { x: 1, y: 0 }],
  ['ArrowUp', { x: 0, y: -1 }],
  ['ArrowDown', { x: 0, y: 1 }],
])

/** Geometry drawn here, not a browser window, imported image, or real page. */
function SampleScreen({ label }: { label: string }) {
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

function RegionOutline({ region, draft }: { region: SampleRegion; draft?: boolean }) {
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

/** A disposable preview. Closing it never changes the board or saves the selection. */
export function SampleAreaPreview({ close }: { close(): void }) {
  const { t } = useTranslation()
  const helpId = useId()
  const canvas = useRef<SVGSVGElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const pickerButton = useRef<HTMLButtonElement>(null)
  const raster = useRef<HTMLCanvasElement>(null)
  const generation = useRef(0)
  const [source, setSource] = useState<Source | null>(null)
  const [imageStatus, setImageStatus] = useState<ImageStatus | null>(null)
  const [focused, setFocused] = useState(false)
  const [point, setPoint] = useState(CENTER)
  const [anchor, setAnchor] = useState<Point | null>(null)
  const [selection, setSelection] = useState<SampleRegion | null>(null)
  const [tooSmall, setTooSmall] = useState(false)

  useEffect(() => {
    canvas.current?.focus()
  }, [])

  const bounds = source?.bounds ?? SAMPLE_BOUNDS

  function resetRegion(next: Point) {
    setPoint(next)
    setAnchor(null)
    setSelection(null)
    setTooSmall(false)
  }

  function resetSource() {
    generation.current++
    setSource(null)
    setImageStatus(null)
    // Assigning the bounded width again clears and resets the old pixel buffer.
    if (raster.current) raster.current.width = WIDTH
    resetRegion(CENTER)
  }

  async function importPng(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    const surface = raster.current
    if (!file || !surface) return
    const active = ++generation.current
    const isCurrent = () => raster.current === surface && generation.current === active
    if (pickerButton.current === input.ownerDocument.activeElement) canvas.current?.focus()
    setImageStatus('loading')
    const result = await readLocalPng(file, isCurrent)
    if (result.state === 'ready') {
      try {
        if (!isCurrent()) return
        const context = surface.getContext('2d')
        if (!context) throw new Error('No preview canvas')
        const region = fitSampleImage(result.size)
        // Commit a single paint, including clearing pixels outside the new contain-fit.
        const composite = context.globalCompositeOperation
        context.globalCompositeOperation = 'copy'
        try {
          context.drawImage(result.bitmap, region.x, region.y, region.width, region.height)
        } finally {
          context.globalCompositeOperation = composite
        }
        resetRegion({
          x: Math.round(region.x + region.width / 2),
          y: Math.round(region.y + region.height / 2),
        })
        setSource({ size: result.size, bounds: region })
        setImageStatus('ready')
      } catch {
        setImageStatus('invalid')
      } finally {
        result.bitmap.close()
      }
    } else if (result.state !== 'cancelled' && isCurrent()) {
      setImageStatus(result.state)
    }
  }

  function choose(next: Point) {
    setPoint(next)
    if (!anchor) {
      setAnchor(next)
      setTooSmall(false)
      return
    }
    const region = acceptedSampleRegion(anchor, next, bounds)
    setAnchor(null)
    setTooSmall(region === null)
    if (region) setSelection(region)
  }

  function cancel() {
    setAnchor(null)
    setTooSmall(false)
    canvas.current?.focus()
  }

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (imageStatus === 'loading' || event.altKey || event.ctrlKey || event.metaKey) return
    const direction = DIRECTIONS.get(event.key)
    if (direction) {
      event.preventDefault()
      const step = event.shiftKey ? 32 : 8
      const next = clampSamplePoint(
        {
          x: point.x + direction.x * step,
          y: point.y + direction.y * step,
        },
        bounds,
      )
      if (next) setPoint(next)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (!event.repeat) choose(point)
    } else if (event.key === 'Escape' && anchor) {
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
  }

  const draft = anchor ? sampleRegion(anchor, point, bounds) : null
  return (
    <section className="flex h-full min-w-0 flex-col gap-(--bk-space-2) overflow-auto p-(--bk-space-3)">
      <div className="flex flex-wrap gap-(--bk-space-2)">
        <Button
          variant="secondary"
          className={CONTROL}
          onClick={() => {
            generation.current++
            close()
          }}
        >
          {t('panel.sketch.sample.back')}
        </Button>
        <Button
          variant="secondary"
          className={CONTROL}
          ref={pickerButton}
          disabled={imageStatus === 'loading'}
          onClick={() => picker.current?.click()}
        >
          {t('panel.sketch.sample.png.choose')}
        </Button>
        <input
          ref={picker}
          type="file"
          accept="image/png,.png"
          className="hidden"
          aria-label={t('panel.sketch.sample.png.choose')}
          onChange={(event) => void importPng(event)}
        />
        <Button
          variant="secondary"
          className={CONTROL}
          disabled={!source && imageStatus !== 'loading'}
          onClick={() => {
            resetSource()
            canvas.current?.focus()
          }}
        >
          {t('panel.sketch.sample.png.reset')}
        </Button>
        <Button
          variant="secondary"
          className={CONTROL}
          disabled={imageStatus === 'loading' || !anchor}
          onClick={cancel}
        >
          {t('panel.sketch.sample.cancel')}
        </Button>
        <Button
          variant="secondary"
          className={CONTROL}
          disabled={imageStatus === 'loading' || !selection}
          onClick={() => {
            setSelection(null)
            cancel()
          }}
        >
          {t('panel.sketch.sample.clear')}
        </Button>
      </div>
      <p id={helpId} className="wrap-anywhere text-sm text-muted">
        {t('panel.sketch.sample.help')}
      </p>
      <p className="wrap-anywhere text-sm text-muted">{t('panel.sketch.sample.localOnly')}</p>
      <p aria-live="polite" className="wrap-anywhere text-sm text-muted">
        {imageStatus === 'ready' && source
          ? t('panel.sketch.sample.png.ready', source.size)
          : imageStatus
            ? t(`panel.sketch.sample.png.${imageStatus}`)
            : ''}
        {source && imageStatus && imageStatus !== 'ready' && (
          <> {t('panel.sketch.sample.png.kept')}</>
        )}
      </p>
      <svg
        ref={canvas}
        role="group"
        aria-label={t(source ? 'panel.sketch.sample.png.title' : 'panel.sketch.sample.title')}
        aria-describedby={helpId}
        tabIndex={0}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="min-h-48 w-full flex-1 cursor-crosshair select-none overflow-hidden rounded-(--bk-radius) text-fg focus-visible:outline-2 focus-visible:outline-accent"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          if (imageStatus === 'loading' || event.button !== 0) return
          const next = boardPoint(
            event.currentTarget.getBoundingClientRect(),
            event.clientX,
            event.clientY,
            false,
          )
          if (next && pointInSample(next, bounds)) {
            event.currentTarget.focus()
            choose(next)
          }
        }}
        onPointerMove={(event) => {
          if (
            imageStatus === 'loading' ||
            !anchor ||
            !event.isPrimary ||
            event.pointerType !== 'mouse'
          )
            return
          const next = boardPoint(
            event.currentTarget.getBoundingClientRect(),
            event.clientX,
            event.clientY,
            true,
          )
          if (next) setPoint(clampSamplePoint(next, bounds) ?? point)
        }}
      >
        {source ? (
          <rect width={WIDTH} height={HEIGHT} className="fill-bg" />
        ) : (
          <SampleScreen label={t('panel.sketch.sample.mock')} />
        )}
        <foreignObject width={WIDTH} height={HEIGHT} aria-hidden="true" pointerEvents="none">
          <canvas ref={raster} width={WIDTH} height={HEIGHT} className="block h-full w-full" />
        </foreignObject>
        {selection && <RegionOutline region={selection} />}
        {draft && draft.width > 0 && draft.height > 0 && <RegionOutline region={draft} draft />}
        {focused && (
          <circle
            aria-hidden="true"
            pointerEvents="none"
            cx={point.x}
            cy={point.y}
            r={13}
            fill="none"
            stroke="currentColor"
            strokeWidth={3}
          />
        )}
      </svg>
      <p role="status" className="wrap-anywhere text-sm">
        {anchor
          ? t('panel.sketch.sample.first')
          : tooSmall
            ? t('panel.sketch.sample.tiny')
            : selection
              ? source
                ? t(
                    'panel.sketch.sample.png.selected',
                    sourceRegionSize(selection, bounds, source.size),
                  )
                : t('panel.sketch.sample.selected', {
                    width: selection.width,
                    height: selection.height,
                  })
              : t('panel.sketch.sample.none')}
      </p>
    </section>
  )
}
