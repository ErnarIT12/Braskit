import { Button } from '@braskit/ui'
import type { PanelVisibility } from '@braskit/workbench'
import { useRef, useLayoutEffect, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { PngSize } from './local-png.ts'
import { thumbnailSize, type SampleRegion } from './sample-region.ts'
import { SampleScreen } from './SampleScreen.tsx'
import { AnnotationEditor } from './AnnotationEditor.tsx'
import { useCropAnnotation, type AnnotationCopy } from './use-crop-annotation.ts'

const CONTROL = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'

export type Crop = {
  rect: SampleRegion
  png: boolean
  size: PngSize
  status: 'ready' | 'loading' | 'invalid' | 'busy'
}

export function CropPreview({
  crop,
  raster,
  back,
  copy,
  visibility,
  annotationScrub,
}: {
  crop: Crop | null
  raster: RefObject<HTMLCanvasElement | null>
  back(): void
  copy: AnnotationCopy
  visibility: PanelVisibility | undefined
  annotationScrub: RefObject<(() => void) | null>
}) {
  const { t } = useTranslation()
  const close = useRef<HTMLButtonElement>(null)
  const open = crop !== null
  const annotation = useCropAnnotation({ crop, copy, visibility, parentScrub: annotationScrub })
  const marked = annotation.view
  useLayoutEffect(() => {
    if (open) close.current?.focus()
  }, [open])
  const rect = crop?.rect
  const thumb = rect ? thumbnailSize(rect) : null
  return (
    <>
      <section
        hidden={!open || !!marked}
        aria-label={t('panel.sketch.sample.crop.title')}
        className={open && !marked ? 'h-full space-y-3 overflow-auto p-(--bk-space-3)' : 'hidden'}
      >
        <Button
          key={annotation.backEpoch}
          ref={close}
          variant="secondary"
          onClick={() => {
            if (annotation.permitsRaw()) back()
          }}
        >
          {t('panel.sketch.sample.crop.back')}
        </Button>
        {crop && rect && thumb && (
          <>
            <h2>{t('panel.sketch.sample.crop.title')}</h2>
            <p className="wrap-anywhere text-sm text-muted">
              {t('panel.sketch.sample.crop.original')}
            </p>
            <p className="wrap-anywhere text-sm">
              {t(
                crop.png
                  ? 'panel.sketch.sample.crop.pngSize'
                  : 'panel.sketch.sample.crop.sampleSize',
                {
                  ...rect,
                  sourceWidth: crop.size.width,
                  sourceHeight: crop.size.height,
                },
              )}
            </p>
            {crop.status !== 'ready' && (
              <p role={crop.status === 'invalid' ? 'alert' : 'status'}>
                {t(`panel.sketch.sample.crop.${crop.status}`)}
              </p>
            )}
            {!crop.png && (
              <svg
                role="img"
                aria-label={t('panel.sketch.sample.crop.title')}
                viewBox={`${rect.x} ${rect.y} ${rect.width} ${rect.height}`}
                width={thumb.width}
                height={thumb.height}
                preserveAspectRatio="none"
                className="block h-auto max-w-full overflow-hidden text-fg"
              >
                <SampleScreen label={t('panel.sketch.sample.mock')} />
              </svg>
            )}
          </>
        )}
        <canvas
          ref={raster}
          width={1}
          height={1}
          data-testid="sketch-crop-raster"
          hidden={!crop?.png || crop.status !== 'ready'}
          role="img"
          aria-label={t('panel.sketch.sample.crop.title')}
          className={crop?.png && crop.status === 'ready' ? 'block h-auto max-w-full' : 'hidden'}
        />
        {crop?.png && crop.status === 'ready' && thumb && (
          <div className="space-y-2">
            <p className="wrap-anywhere text-sm text-muted">
              {t('panel.sketch.sample.crop.copy.disclosure', thumb)}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                key={'raw-prepare:' + annotation.epoch}
                variant="secondary"
                className={CONTROL}
                disabled={
                  !annotation.canRawOutput || copy.state === 'preparing' || copy.state === 'ready'
                }
                onClick={(event) => {
                  if (annotation.permitsRawOutput())
                    void copy.prepare(event.currentTarget, annotation.permitsRawOutput)
                }}
              >
                {t('panel.sketch.sample.crop.copy.prepare')}
              </Button>
              <Button
                key={'raw-download:' + annotation.epoch}
                variant="secondary"
                className={CONTROL}
                disabled={!annotation.canRawOutput || copy.state !== 'ready'}
                onClick={(event) => {
                  if (annotation.permitsRawOutput())
                    copy.download(event.currentTarget, annotation.permitsRawOutput)
                }}
              >
                {t('panel.sketch.sample.crop.copy.download')}
              </Button>
              <Button
                key={'annotate:' + annotation.epoch}
                ref={annotation.trigger}
                variant="secondary"
                className={CONTROL}
                disabled={!annotation.canOpen}
                onClick={(event) => annotation.open(event.currentTarget)}
              >
                {t('panel.sketch.annotation.open')}
              </Button>
            </div>
            {!annotation.canRawOutput && (
              <p className="text-sm text-muted wrap-anywhere">
                {t('panel.sketch.sample.crop.copy.scopeUnavailable')}
              </p>
            )}
            {copy.state && (
              <p role="status" className="wrap-anywhere text-sm">
                {t(`panel.sketch.sample.crop.copy.${copy.state}`, thumb)}
              </p>
            )}
          </div>
        )}
      </section>
      {marked && (
        <AnnotationEditor
          key={marked.epoch}
          source={marked.ticket}
          live={() => annotation.permits(marked)}
          scrub={annotation.childScrub}
          back={() => annotation.close(marked)}
        />
      )}
    </>
  )
}
