import { Button } from '@braskit/ui'
import { chordFromEvent, definePanel, type PanelHostApi } from '@braskit/workbench'
import { PencilIcon } from 'lucide-react'
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useWorkbenchProject } from '../../providers.tsx'
import { SketchBoardsContext } from './context.ts'
import { useSketchPreview } from './use-sketch-preview.ts'
import { SampleAreaPreview } from './SampleAreaPreview.tsx'
import {
  appendPoint,
  boardPoint,
  HEIGHT,
  MAX_POINTS,
  MAX_STROKES,
  WIDTH,
  type Point,
  type Stroke,
  type Tool,
  shapeStroke,
} from './model.ts'

type Input = number | 'keyboard'
type HistoryAction = 'undo' | 'redo'
type ActiveStroke = { input: Input; tool: Tool; anchor: Point; points: Stroke }
const TOOLS = ['pen', 'rectangle', 'arrow'] as const
const CONTROL_CLASS = 'h-auto min-h-(--bk-row-height) max-w-full whitespace-normal wrap-anywhere'
const CENTER: Point = { x: WIDTH / 2, y: HEIGHT / 2 }
const DIRECTION: Readonly<Record<string, Point | undefined>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
}

function Ink({ points }: { points: Stroke }) {
  const first = points[0]
  if (!first) return null
  if (points.length === 1) return <circle cx={first.x} cy={first.y} r={4} fill="currentColor" />
  return (
    <polyline
      points={points.map(({ x, y }) => `${x},${y}`).join(' ')}
      fill="none"
      stroke="currentColor"
      strokeWidth={8}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  )
}

function Sketch({ api }: { api: PanelHostApi }) {
  const { t } = useTranslation()
  const boards = useContext(SketchBoardsContext)
  if (!boards) throw new Error('Sketch board store is missing')
  const scope = useWorkbenchProject()
  const keyboardHelpId = useId()
  const drawing = useSyncExternalStore(boards.subscribe, () => boards.get(scope))
  const canAdd = useSyncExternalStore(boards.subscribe, () => boards.canAdd(scope))
  const canRedo = useSyncExternalStore(boards.subscribe, () => boards.canRedo(scope))
  const [tool, setTool] = useState<Tool>('pen')
  const [draft, setDraft] = useState<Stroke>([])
  const [cursor, setCursor] = useState<Point | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const preview = useSketchPreview(api.windowLocation)
  const samplePreview = preview.visible
  const sampleButton = useRef<HTMLButtonElement>(null)
  const returnToDrawing = useRef(false)
  const active = useRef<ActiveStroke | null>(null)
  const position = useRef<Point>(CENTER)
  const canvas = useRef<SVGSVGElement>(null)
  const clearButton = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)

  useEffect(() => {
    if (confirmClear) cancelButton.current?.focus()
    else if (restoreFocus.current) {
      restoreFocus.current = false
      const target = clearButton.current
      if (target && !target.disabled) target.focus()
      else canvas.current?.focus()
    }
  }, [confirmClear])

  useEffect(() => {
    if (!samplePreview && returnToDrawing.current) {
      returnToDrawing.current = false
      sampleButton.current?.focus()
    }
  }, [samplePreview])

  function closeConfirmation() {
    restoreFocus.current = true
    setConfirmClear(false)
  }

  function start(input: Input, point: Point) {
    if (active.current || !boards?.canAdd(scope) || confirmClear) return false
    const points = [point]
    active.current = { input, tool, anchor: point, points }
    setDraft(points)
    return true
  }

  function add(input: Input, point: Point) {
    const stroke = active.current
    if (!stroke || stroke.input !== input) return
    const points =
      stroke.tool === 'pen'
        ? appendPoint(stroke.points, point)
        : shapeStroke(stroke.tool, stroke.anchor, point)
    if (points === stroke.points) return
    stroke.points = points
    setDraft(points)
  }

  function finish(input: Input, commit: boolean) {
    const stroke = active.current
    if (!stroke || stroke.input !== input) return
    active.current = null
    setDraft([])
    if (commit && (stroke.tool === 'pen' || stroke.points.length > 1))
      boards?.add(scope, stroke.points)
    if (typeof input === 'number' && canvas.current?.hasPointerCapture(input))
      canvas.current.releasePointerCapture(input)
  }

  function pointOf(event: PointerEvent<SVGSVGElement>, clamp: boolean) {
    return boardPoint(
      event.currentTarget.getBoundingClientRect(),
      event.clientX,
      event.clientY,
      clamp,
    )
  }

  function changeHistory(action: HistoryAction, trigger?: HTMLButtonElement) {
    if (!boards || active.current || confirmClear) return
    const restoreFocus = trigger && trigger.ownerDocument.activeElement === trigger
    boards[action](scope)
    const exhausted = action === 'undo' ? boards.get(scope).length === 0 : !boards.canRedo(scope)
    if (exhausted && restoreFocus) canvas.current?.focus()
  }

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (event.defaultPrevented || event.altKey || event.nativeEvent.isComposing || confirmClear)
      return
    if (event.ctrlKey || event.metaKey) {
      const chord = chordFromEvent(event.nativeEvent)
      if (!chord || chord.ctrl === chord.meta) return
      let action: HistoryAction
      if (chord.key === 'z') action = chord.shift ? 'redo' : 'undo'
      else if (chord.key === 'y' && chord.ctrl && !chord.shift) action = 'redo'
      else return
      event.preventDefault()
      if (!event.repeat) changeHistory(action)
      return
    }
    if (event.key === 'Escape' && active.current) {
      event.preventDefault()
      finish(active.current.input, false)
      return
    }
    if (active.current && active.current.input !== 'keyboard') return
    const direction = DIRECTION[event.key]
    if (direction) {
      event.preventDefault()
      const step = event.shiftKey ? 32 : 8
      const point = {
        x: Math.max(0, Math.min(WIDTH, position.current.x + direction.x * step)),
        y: Math.max(0, Math.min(HEIGHT, position.current.y + direction.y * step)),
      }
      position.current = point
      setCursor(point)
      add('keyboard', point)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (event.repeat) return
      if (active.current) finish('keyboard', true)
      else start('keyboard', position.current)
    }
  }

  if (samplePreview) {
    return (
      <SampleAreaPreview
        key={scope ?? 'shared'}
        live={preview.live}
        scrub={preview.scrub}
        visibility={api.panelVisibility}
        close={() => {
          returnToDrawing.current = true
          preview.close()
        }}
      />
    )
  }

  return (
    <section className="flex h-full min-w-0 flex-col gap-(--bk-space-2) overflow-auto p-(--bk-space-3)">
      <div
        role="group"
        aria-label={t('panel.sketch.tools.label')}
        className="flex flex-wrap gap-(--bk-space-2)"
      >
        {TOOLS.map((item) => (
          <Button
            key={item}
            variant={tool === item ? 'default' : 'secondary'}
            className={CONTROL_CLASS}
            aria-pressed={tool === item}
            disabled={confirmClear || draft.length > 0}
            onClick={() => {
              if (!active.current && !confirmClear) setTool(item)
            }}
          >
            {t(`panel.sketch.tools.${item}`)}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-(--bk-space-2)">
        <Button
          variant="secondary"
          className={CONTROL_CLASS}
          disabled={confirmClear || drawing.length === 0 || draft.length > 0}
          onClick={(event) => changeHistory('undo', event.currentTarget)}
        >
          {t('panel.sketch.undo')}
        </Button>
        <Button
          variant="secondary"
          className={CONTROL_CLASS}
          disabled={confirmClear || !canRedo || draft.length > 0}
          onClick={(event) => changeHistory('redo', event.currentTarget)}
        >
          {t('panel.sketch.redo')}
        </Button>
        <Button
          variant="secondary"
          className={CONTROL_CLASS}
          disabled={confirmClear || (drawing.length === 0 && !canRedo) || draft.length > 0}
          ref={clearButton}
          onClick={() => setConfirmClear(true)}
        >
          {t('panel.sketch.clear')}
        </Button>
        <Button
          ref={sampleButton}
          variant="secondary"
          className={CONTROL_CLASS}
          disabled={confirmClear || draft.length > 0 || preview.outside}
          onClick={(event) => {
            if (!active.current && !confirmClear) preview.open(event.currentTarget)
          }}
        >
          {t('panel.sketch.sample.open')}
        </Button>
      </div>
      {preview.outside && <p role="status">{t('panel.sketch.sample.mainOnly')}</p>}
      {confirmClear && (
        <div
          role="group"
          aria-label={t('panel.sketch.clearPrompt')}
          className="flex flex-wrap items-center gap-(--bk-space-2)"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              closeConfirmation()
            }
          }}
        >
          <span className="wrap-anywhere">{t('panel.sketch.clearPrompt')}</span>
          <Button
            variant="secondary"
            className={CONTROL_CLASS}
            onClick={() => {
              boards.clear(scope)
              closeConfirmation()
            }}
          >
            {t('panel.sketch.clearYes')}
          </Button>
          <Button
            variant="secondary"
            className={CONTROL_CLASS}
            ref={cancelButton}
            onClick={closeConfirmation}
          >
            {t('common.cancel')}
          </Button>
        </div>
      )}
      <p className="wrap-anywhere text-sm text-muted">{t('panel.sketch.localOnly')}</p>
      <p id={keyboardHelpId} className="wrap-anywhere text-sm text-muted">
        {t('panel.sketch.keys')}
      </p>
      {(!canAdd || draft.length >= MAX_POINTS) && (
        <p role="status" className="wrap-anywhere text-sm text-muted">
          {t(
            draft.length >= MAX_POINTS
              ? 'panel.sketch.strokeLimit'
              : drawing.length >= MAX_STROKES
                ? 'panel.sketch.boardStrokeLimit'
                : 'panel.sketch.boardLimit',
          )}
        </p>
      )}
      <svg
        ref={canvas}
        data-testid="sketch-canvas"
        aria-label={t('panel.sketch.title')}
        aria-describedby={keyboardHelpId}
        aria-keyshortcuts="Control+Z Meta+Z Control+Shift+Z Meta+Shift+Z Control+Y"
        role="group"
        tabIndex={0}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="min-h-32 w-full flex-1 touch-none select-none overflow-hidden rounded-(--bk-radius) text-fg focus-visible:outline-2 focus-visible:outline-accent"
        onFocus={() => setCursor(position.current)}
        onBlur={() => {
          setCursor(null)
          if (active.current) finish(active.current.input, false)
        }}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || active.current) return
          const point = pointOf(event, false)
          if (!point || !start(event.pointerId, point)) return
          event.preventDefault()
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {
            finish(event.pointerId, false)
            return
          }
          event.currentTarget.focus({ preventScroll: true })
          setCursor(null)
        }}
        onPointerMove={(event) => {
          if (active.current?.input !== event.pointerId) return
          const point = pointOf(event, true)
          if (point) add(event.pointerId, point)
        }}
        onPointerUp={(event) => {
          if (active.current?.input !== event.pointerId) return
          const point = pointOf(event, true)
          if (!point) {
            finish(event.pointerId, false)
            return
          }
          add(event.pointerId, point)
          finish(event.pointerId, true)
        }}
        onPointerCancel={(event) => finish(event.pointerId, false)}
        onLostPointerCapture={(event) => finish(event.pointerId, false)}
      >
        <rect width={WIDTH} height={HEIGHT} className="fill-surface" />
        <g aria-hidden="true" pointerEvents="none">
          {drawing.map((points, index) => (
            <Ink key={index} points={points} />
          ))}
          <Ink points={tool === 'pen' || draft.length > 1 ? draft : []} />
          {cursor && (
            <circle
              cx={cursor.x}
              cy={cursor.y}
              r={12}
              fill="none"
              stroke="currentColor"
              strokeWidth={3}
            />
          )}
        </g>
      </svg>
    </section>
  )
}

export const sketchPanel = definePanel({
  type: 'sketch',
  title: (t) => t('panel.sketch.title'),
  icon: PencilIcon,
  component: Sketch,
  params: z.object({}),
})
