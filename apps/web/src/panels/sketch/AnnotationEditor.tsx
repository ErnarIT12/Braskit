import { Button } from '@braskit/ui'
import {
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type RefObject,
  type PointerEvent,
  type KeyboardEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  annotationMark,
  annotationPoint,
  appendAnnotation,
  undoAnnotation,
  redoAnnotation,
  paintAnnotation,
  EMPTY_ANNOTATION,
  MAX_ANNOTATION_MARKS,
  type AnnotationTool,
  type AnnotationPoint,
  type AnnotationHistory,
} from './annotation-model.ts'
import { thumbnailSize } from './sample-region.ts'
import type { ReadyCrop } from './use-preview-png-export.ts'
import { useAnnotatedPngExport } from './use-annotated-png-export.ts'

const labels = 'panel.sketch.annotation' as const
const control = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'
const tools = ['rectangle', 'arrow'] as const
const direction = new Map<string, AnnotationPoint>([
  ['ArrowLeft', { x: -1, y: 0 }],
  ['ArrowRight', { x: 1, y: 0 }],
  ['ArrowUp', { x: 0, y: -1 }],
  ['ArrowDown', { x: 0, y: 1 }],
])
type Input = number | 'keyboard'
type Gesture = Readonly<{
  input: Input
  tool: AnnotationTool
  from: AnnotationPoint
  to: AnnotationPoint
}>

export function AnnotationEditor({
  source,
  live,
  scrub,
  back,
}: {
  source: ReadyCrop
  live(): boolean
  scrub: RefObject<(() => void) | null>
  back(): void
}) {
  const { t } = useTranslation(),
    helpId = useId(),
    size = thumbnailSize(source.crop.rect)
  const raster = useRef<HTMLCanvasElement>(null),
    position = useRef<AnnotationPoint>({
      x: Math.floor(size.width / 2),
      y: Math.floor(size.height / 2),
    })
  const [cursor, setCursor] = useState<AnnotationPoint | null>(null),
    [tool, setTool] = useState<AnnotationTool>('rectangle'),
    toolRef = useRef<AnnotationTool>('rectangle')
  const [history, setHistory] = useState(EMPTY_ANNOTATION),
    held = useRef<AnnotationHistory>(EMPTY_ANNOTATION)
  const stroke = useRef<Gesture | null>(null),
    [drawing, setDrawing] = useState(false),
    [paintOk, setPaintOk] = useState(false)
  const revision = useRef(0),
    [version, setVersion] = useState(0)
  const copy = useAnnotatedPngExport({
    raster,
    size,
    revision,
    renderedRevision: version,
    live,
    canExport: () => stroke.current === null && held.current.marks.length > 0,
  })
  function editable(surface: HTMLCanvasElement) {
    const exact = () =>
      raster.current === surface &&
      surface.isConnected &&
      surface.ownerDocument.defaultView === window
    return exact() && live() && exact()
  }
  function invalidate() {
    copy.retire()
    const next = ++revision.current
    setVersion(next)
    return next
  }
  function repaint() {
    const surface = raster.current,
      marks = held.current,
      gesture = stroke.current,
      number = revision.current
    if (!surface) return
    const exact = () =>
      raster.current === surface &&
      held.current === marks &&
      stroke.current === gesture &&
      revision.current === number &&
      surface.isConnected
    const current = () => exact() && live() && exact()
    if (!current()) return
    const draft = gesture ? annotationMark(gesture.tool, gesture.from, gesture.to, size) : null
    const ok = paintAnnotation(
      source.surface,
      surface,
      size,
      draft ? [...marks.marks, draft] : marks.marks,
      current,
    )
    if (!current()) return
    setPaintOk(ok)
    if (ok && !gesture && marks.marks.length) copy.commit(surface, number)
  }
  const retireCopy = copy.retire
  useLayoutEffect(() => {
    const surface = raster.current
    const wipe = () => {
      stroke.current = null
      held.current = EMPTY_ANNOTATION
      revision.current++
      retireCopy(false)
      if (surface) {
        surface.width = 1
        surface.height = 1
      }
    }
    scrub.current = wipe
    setHistory(held.current)
    setDrawing(stroke.current !== null)
    setVersion(revision.current)
    repaint()
    surface?.focus()
    return () => {
      wipe()
      if (scrub.current === wipe) scrub.current = null
    }
    // The editor is keyed to an exact crop grant; subsequent edits paint synchronously.
  }, [source, scrub, retireCopy])
  function start(input: Input, point: AnnotationPoint) {
    const surface = raster.current,
      old = held.current
    if (
      !surface ||
      revision.current !== version ||
      held.current !== history ||
      stroke.current ||
      old.marks.length >= MAX_ANNOTATION_MARKS ||
      !editable(surface) ||
      stroke.current ||
      held.current !== old ||
      revision.current !== version
    )
      return false
    const nextVersion = invalidate()
    if (
      !editable(surface) ||
      stroke.current ||
      held.current !== old ||
      revision.current !== nextVersion
    )
      return false
    stroke.current = { input, tool: toolRef.current, from: point, to: point }
    setDrawing(true)
    repaint()
    return true
  }
  function move(input: Input, point: AnnotationPoint) {
    const surface = raster.current,
      old = stroke.current
    if (!surface || !old || old.input !== input || !editable(surface) || stroke.current !== old)
      return
    position.current = point
    if (point.x === old.to.x && point.y === old.to.y) return
    stroke.current = { ...old, to: point }
    repaint()
  }
  function finish(input: Input, commit: boolean) {
    const surface = raster.current,
      old = stroke.current,
      marks = held.current,
      number = revision.current
    if (!old || old.input !== input || !surface) return
    if (
      !editable(surface) ||
      stroke.current !== old ||
      held.current !== marks ||
      revision.current !== number
    )
      return
    stroke.current = null
    setDrawing(false)
    const nextVersion = invalidate()
    if (
      editable(surface) &&
      stroke.current === null &&
      held.current === marks &&
      revision.current === nextVersion
    ) {
      const mark = commit ? annotationMark(old.tool, old.from, old.to, size) : null
      if (mark) {
        held.current = appendAnnotation(held.current, mark, size)
        setHistory(held.current)
      }
      repaint()
    }
    if (typeof input === 'number' && surface.hasPointerCapture(input)) {
      try {
        surface.releasePointerCapture(input)
      } catch {}
    }
  }
  function changeHistory(action: (old: AnnotationHistory) => AnnotationHistory) {
    const surface = raster.current,
      old = held.current
    if (
      !surface ||
      held.current !== history ||
      revision.current !== version ||
      stroke.current ||
      !editable(surface) ||
      held.current !== old ||
      revision.current !== version
    )
      return
    const next = action(old)
    if (next === old) return
    const nextVersion = invalidate()
    if (
      !editable(surface) ||
      stroke.current ||
      held.current !== old ||
      revision.current !== nextVersion
    )
      return
    held.current = next
    setHistory(next)
    repaint()
  }
  function pointOf(event: PointerEvent<HTMLCanvasElement>, clamp: boolean) {
    return annotationPoint(
      event.currentTarget.getBoundingClientRect(),
      size,
      event.clientX,
      event.clientY,
      clamp,
    )
  }
  function onKeyDown(event: KeyboardEvent<HTMLCanvasElement>) {
    if (event.defaultPrevented || event.altKey || event.nativeEvent.isComposing) return
    if (event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape' && stroke.current) {
      event.preventDefault()
      finish(stroke.current.input, false)
      return
    }
    if (stroke.current && stroke.current.input !== 'keyboard') return
    const dir = direction.get(event.key)
    if (dir) {
      event.preventDefault()
      const step = event.shiftKey ? 8 : 1
      const point = {
        x: Math.max(0, Math.min(size.width - 1, position.current.x + dir.x * step)),
        y: Math.max(0, Math.min(size.height - 1, position.current.y + dir.y * step)),
      }
      if (!editable(event.currentTarget)) return
      position.current = point
      setCursor(point)
      move('keyboard', point)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (event.repeat) return
      if (stroke.current) finish('keyboard', true)
      else start('keyboard', position.current)
    }
  }
  const canPrepare = paintOk && !drawing && history.marks.length > 0
  return (
    <section
      aria-label={t(`${labels}.title`)}
      className="h-full min-w-0 space-y-3 overflow-auto p-(--bk-space-3)"
    >
      <Button variant="secondary" className={control} onClick={back}>
        {t(`${labels}.back`)}
      </Button>
      <h2>{t(`${labels}.title`)}</h2>
      <p className="text-sm text-muted wrap-anywhere">{t(`${labels}.disclosure`, size)}</p>
      <div role="group" aria-label={t(`${labels}.tools`)} className="flex flex-wrap gap-2">
        {tools.map((item) => (
          <Button
            key={item}
            variant={tool === item ? 'default' : 'secondary'}
            className={control}
            aria-pressed={tool === item}
            disabled={drawing}
            onClick={() => {
              const surface = raster.current
              if (surface && !stroke.current && editable(surface)) {
                toolRef.current = item
                setTool(item)
              }
            }}
          >
            {t(`panel.sketch.tools.${item}`)}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          className={control}
          disabled={drawing || !history.marks.length}
          key={'undo:' + version}
          onClick={() => changeHistory(undoAnnotation)}
        >
          {t(`${labels}.undo`)}
        </Button>
        <Button
          variant="secondary"
          className={control}
          disabled={drawing || !history.undone.length}
          key={'redo:' + version}
          onClick={() => changeHistory(redoAnnotation)}
        >
          {t(`${labels}.redo`)}
        </Button>
        <Button
          variant="secondary"
          className={control}
          disabled={drawing || (!history.marks.length && !history.undone.length)}
          key={'clear:' + version}
          onClick={() => changeHistory(() => EMPTY_ANNOTATION)}
        >
          {t(`${labels}.clear`)}
        </Button>
      </div>
      <p id={helpId} className="text-sm text-muted wrap-anywhere">
        {t(`${labels}.keys`)}
      </p>
      {history.marks.length >= MAX_ANNOTATION_MARKS && <p role="status">{t(`${labels}.limit`)}</p>}
      {!paintOk && <p role="status">{t(`${labels}.paintFailed`)}</p>}
      <div className="relative inline-block max-w-full">
        <canvas
          ref={raster}
          width={size.width}
          height={size.height}
          data-testid="sketch-annotation-raster"
          tabIndex={0}
          role="group"
          aria-label={t(`${labels}.canvas`)}
          aria-describedby={helpId}
          className="block h-auto max-w-full touch-none select-none focus-visible:outline-2 focus-visible:outline-accent"
          onFocus={() => setCursor(position.current)}
          onBlur={() => {
            setCursor(null)
            if (stroke.current) finish(stroke.current.input, false)
          }}
          onKeyDown={onKeyDown}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || stroke.current) return
            const point = pointOf(event, false)
            if (!point || !start(event.pointerId, point)) return
            event.preventDefault()
            try {
              event.currentTarget.setPointerCapture(event.pointerId)
            } catch {
              finish(event.pointerId, false)
              return
            }
            position.current = point
            event.currentTarget.focus({ preventScroll: true })
            setCursor(null)
          }}
          onPointerMove={(event) => {
            if (stroke.current?.input !== event.pointerId) return
            const point = pointOf(event, true)
            if (point) move(event.pointerId, point)
          }}
          onPointerUp={(event) => {
            if (stroke.current?.input !== event.pointerId) return
            const point = pointOf(event, true)
            if (!point) {
              finish(event.pointerId, false)
              return
            }
            move(event.pointerId, point)
            finish(event.pointerId, true)
          }}
          onPointerCancel={(event) => finish(event.pointerId, false)}
          onLostPointerCapture={(event) => finish(event.pointerId, false)}
        />
        {cursor && (
          <svg
            aria-hidden="true"
            viewBox={`0 0 ${size.width} ${size.height}`}
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <circle
              cx={cursor.x + 0.5}
              cy={cursor.y + 0.5}
              r={2}
              fill="none"
              className="stroke-fg"
              strokeWidth={1}
            />
          </svg>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          key={'prepare:' + version}
          variant="secondary"
          className={control}
          disabled={!canPrepare || copy.state === 'preparing' || copy.state === 'ready'}
          onClick={(event) => void copy.prepare(event.currentTarget)}
        >
          {t(`${labels}.prepare`)}
        </Button>
        <Button
          key={'download:' + version}
          variant="secondary"
          className={control}
          disabled={!canPrepare || copy.state !== 'ready'}
          onClick={(event) => copy.download(event.currentTarget)}
        >
          {t(`${labels}.download`)}
        </Button>
      </div>
      {copy.state && (
        <p role="status" className="text-sm wrap-anywhere">
          {t(`${labels}.${copy.state}`, size)}
        </p>
      )}
    </section>
  )
}
