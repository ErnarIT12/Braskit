import { Button } from '@braskit/ui'
import { useRef, useLayoutEffect, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { PngSize } from './local-png.ts'
import { thumbnailSize, type SampleRegion } from './sample-region.ts'
import { SampleScreen } from './SampleScreen.tsx'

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
}: {
  crop: Crop | null
  raster: RefObject<HTMLCanvasElement | null>
  back(): void
}) {
  const { t } = useTranslation()
  const close = useRef<HTMLButtonElement>(null)
  const open = crop !== null
  useLayoutEffect(() => {
    if (open) close.current?.focus()
  }, [open])
  const rect = crop?.rect
  const thumb = rect ? thumbnailSize(rect) : null
  return (
    <section
      hidden={!open}
      aria-label={t('panel.sketch.sample.crop.title')}
      className={open ? 'h-full space-y-3 overflow-auto p-(--bk-space-3)' : 'hidden'}
    >
      <Button ref={close} variant="secondary" onClick={back}>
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
              crop.png ? 'panel.sketch.sample.crop.pngSize' : 'panel.sketch.sample.crop.sampleSize',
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
    </section>
  )
}
