import { Button } from '@braskit/ui'
import type { PanelVisibility } from '@braskit/workbench'
import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { SampleScreen } from './SampleScreen.tsx'
import { RegionOutline } from './RegionOutline.tsx'
import { usePreviewPngExport } from './use-preview-png-export.ts'
import { CropPreview, type Crop } from './CropPreview.tsx'
import { readLocalCrop, readLocalPng, type PngSize } from './local-png.ts'
import { boardPoint, HEIGHT, WIDTH, type Point } from './model.ts'
import {
  acceptedSampleRegion,
  clampSamplePoint,
  fitSampleImage,
  pointInSample,
  SAMPLE_BOUNDS,
  sampleRegion,
  sourceRegionSize,
  sourceRect,
  thumbnailSize,
  type SampleRegion,
} from './sample-region.ts'

const CONTROL = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'
type ImageStatus = 'loading' | 'ready' | 'invalid' | 'tooLarge' | 'busy'
type Source = { size: PngSize; bounds: SampleRegion; blob: Blob }

const CENTER: Point = { x: WIDTH / 2, y: HEIGHT / 2 }
const DIRECTIONS = new Map<string, Point>([
  ['ArrowLeft', { x: -1, y: 0 }],
  ['ArrowRight', { x: 1, y: 0 }],
  ['ArrowUp', { x: 0, y: -1 }],
  ['ArrowDown', { x: 0, y: 1 }],
])

/** A disposable preview. Closing it never changes the board or saves the selection. */
export function SampleAreaPreview({
  close,
  live,
  scrub,
  visibility,
}: {
  close(): void
  live(): boolean
  scrub: RefObject<(() => void) | null>
  visibility: PanelVisibility | undefined
}) {
  const { t } = useTranslation()
  const helpId = useId()
  const canvas = useRef<SVGSVGElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const pickerButton = useRef<HTMLButtonElement>(null)
  const raster = useRef<HTMLCanvasElement>(null)
  const generation = useRef(0)
  const pickerGeneration = useRef<number | null>(null)
  const cropRaster = useRef<HTMLCanvasElement>(null)
  const annotationScrub = useRef<(() => void) | null>(null)
  const previewButton = useRef<HTMLButtonElement>(null)
  const restorePreviewFocus = useRef(false)
  const [crop, setCrop] = useState<Crop | null>(null)
  const [source, setSource] = useState<Source | null>(null)
  const [imageStatus, setImageStatus] = useState<ImageStatus | null>(null)
  const [focused, setFocused] = useState(false)
  const [point, setPoint] = useState(CENTER)
  const [anchor, setAnchor] = useState<Point | null>(null)
  const [selection, setSelection] = useState<SampleRegion | null>(null)
  const [tooSmall, setTooSmall] = useState(false)
  const pngCopy = usePreviewPngExport({
    crop,
    source: source?.blob,
    raster: cropRaster,
    generation,
    live,
  })
  const { retire: retireCopy, commit: commitCopy } = pngCopy

  useEffect(() => {
    canvas.current?.focus()
  }, [])

  useLayoutEffect(() => {
    const full = raster.current
    const thumb = cropRaster.current
    const fileInput = picker.current
    const cancelPicker = () => {
      pickerGeneration.current = null
    }
    fileInput?.addEventListener('cancel', cancelPicker)
    const wipe = () => {
      annotationScrub.current?.()
      retireCopy()
      generation.current++
      pickerGeneration.current = null
      if (full) {
        full.width = 1
        full.height = 1
      }
      if (thumb) {
        thumb.width = 1
        thumb.height = 1
      }
    }
    scrub.current = wipe
    return () => {
      fileInput?.removeEventListener('cancel', cancelPicker)
      wipe()
      if (scrub.current === wipe) scrub.current = null
    }
  }, [scrub, retireCopy])
  useLayoutEffect(() => {
    if (!crop && restorePreviewFocus.current) {
      restorePreviewFocus.current = false
      previewButton.current?.focus()
    }
  }, [crop])

  const bounds = source?.bounds ?? SAMPLE_BOUNDS

  function resetRegion(next: Point) {
    setPoint(next)
    setAnchor(null)
    setSelection(null)
    setTooSmall(false)
  }

  function resetSource() {
    annotationScrub.current?.()
    retireCopy()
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
    const requested = pickerGeneration.current
    pickerGeneration.current = null
    if (
      !file ||
      !surface ||
      !live() ||
      crop ||
      input !== picker.current ||
      input.ownerDocument.defaultView !== window ||
      requested !== generation.current
    )
      return
    retireCopy()
    const active = ++generation.current
    const isCurrent = () =>
      live() &&
      surface.isConnected &&
      surface.ownerDocument.defaultView === window &&
      raster.current === surface &&
      generation.current === active
    if (pickerButton.current === input.ownerDocument.activeElement) canvas.current?.focus()
    setImageStatus('loading')
    const result = await readLocalPng(file, isCurrent)
    if (result.state === 'ready') {
      try {
        if (!isCurrent()) return
        if (surface.width !== WIDTH) surface.width = WIDTH
        if (surface.height !== HEIGHT) surface.height = HEIGHT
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
        setSource({ size: result.size, bounds: region, blob: result.blob })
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

  async function preview(button: HTMLButtonElement) {
    const surface = cropRaster.current
    if (
      !selection ||
      anchor ||
      crop ||
      imageStatus === 'loading' ||
      !surface ||
      !live() ||
      !button.isConnected ||
      button.ownerDocument.defaultView !== window
    )
      return
    const size = source?.size ?? { width: WIDTH, height: HEIGHT }
    const rect = sourceRect(selection, bounds, size)
    if (!rect) return
    const next: Crop = { rect, size, png: !!source, status: source ? 'loading' : 'ready' }
    retireCopy()
    const active = ++generation.current
    pickerGeneration.current = null
    setCrop(next)
    if (!source) return
    const current = () =>
      live() &&
      active === generation.current &&
      surface === cropRaster.current &&
      surface.isConnected &&
      surface.ownerDocument.defaultView === window
    const result = await readLocalCrop({ ...size, blob: source.blob }, rect, current)
    if (result.state === 'ready') {
      try {
        if (!current()) return
        const thumb = thumbnailSize(rect)
        surface.width = thumb.width
        surface.height = thumb.height
        const ctx = surface.getContext('2d')
        if (!ctx) throw Error('No crop canvas')
        ctx.drawImage(result.bitmap, 0, 0)
        const ready: Crop = { ...next, status: 'ready' }
        commitCopy({ crop: ready, source: source.blob, surface, generation: active })
        setCrop(ready)
      } catch {
        setCrop({ ...next, status: 'invalid' })
      } finally {
        result.bitmap.close()
      }
    } else if (result.state !== 'cancelled' && current()) setCrop({ ...next, status: result.state })
  }

  function backToSelection() {
    annotationScrub.current?.()
    retireCopy()
    generation.current++
    if (cropRaster.current) {
      cropRaster.current.width = 1
      cropRaster.current.height = 1
    }
    restorePreviewFocus.current = true
    setCrop(null)
  }

  function choose(next: Point) {
    if (crop || !live()) return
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
    <>
      <section
        hidden={crop !== null}
        className={
          crop
            ? 'hidden'
            : 'flex h-full min-w-0 flex-col gap-(--bk-space-2) overflow-auto p-(--bk-space-3)'
        }
      >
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
            onClick={() => {
              if (crop || !live()) return
              pickerGeneration.current = generation.current
              picker.current?.click()
            }}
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
          <Button
            ref={previewButton}
            variant="secondary"
            className={CONTROL}
            disabled={imageStatus === 'loading' || !selection || !!anchor}
            onClick={(event) => void preview(event.currentTarget)}
          >
            {t('panel.sketch.sample.crop.open')}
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
      <CropPreview
        crop={crop}
        raster={cropRaster}
        back={backToSelection}
        copy={pngCopy}
        visibility={visibility}
        annotationScrub={annotationScrub}
      />
    </>
  )
}
