import { sameDraftRange, validDraftRange, type DraftRange } from './draft-position.ts'
import { invokePositionAction } from './draft-position-native.ts'

export type DraftDirection = 'forward' | 'backward' | 'none'
/** Observational surface snapshot; never grants file/project/connection authority. */
export type DraftSurfaceSnapshot<E extends HTMLElement = HTMLElement> = Readonly<{
  element: E
  display: string
  range: Readonly<DraftRange>
  direction: DraftDirection
}>
export type TextareaDraftSurface = DraftSurfaceSnapshot<HTMLTextAreaElement>

function mounted(element: HTMLTextAreaElement): boolean {
  return (
    element.ownerDocument === window.document &&
    element instanceof window.HTMLTextAreaElement &&
    element.isConnected
  )
}
function directionOf(element: HTMLTextAreaElement): DraftDirection {
  const direction = element.selectionDirection
  return direction === 'forward' || direction === 'backward' ? direction : 'none'
}
function sameDisplay(element: HTMLTextAreaElement, expectedDisplay: string): boolean {
  try {
    return mounted(element) && element.value === expectedDisplay && mounted(element)
  } catch {
    return false
  }
}

/** Read only the actual mounted main-document textarea and exact expected LF display. */
export function readTextareaSurface(
  element: HTMLTextAreaElement,
  expectedDisplay: string,
): TextareaDraftSurface | null {
  try {
    if (!mounted(element)) return null
    const display = element.value
    const range = { start: element.selectionStart, end: element.selectionEnd }
    const direction = directionOf(element)
    if (
      display !== expectedDisplay ||
      !validDraftRange(display, range) ||
      !mounted(element) ||
      element.value !== display ||
      element.selectionStart !== range.start ||
      element.selectionEnd !== range.end ||
      directionOf(element) !== direction ||
      !mounted(element)
    )
      return null
    return { element, display, range, direction }
  } catch {
    return null
  }
}

export function sameDraftSurface(left: DraftSurfaceSnapshot, right: DraftSurfaceSnapshot): boolean {
  return (
    left.element === right.element &&
    left.display === right.display &&
    sameDraftRange(left.range, right.range) &&
    left.direction === right.direction
  )
}

/** Keep the caller's exact grant as the final check after reading a native method. */
export function focusTextareaSurface(
  element: HTMLTextAreaElement,
  expectedDisplay: string,
  permitted: () => boolean,
): boolean {
  if (!sameDisplay(element, expectedDisplay)) return false
  return invokePositionAction(
    element,
    () => element.focus,
    () => sameDisplay(element, expectedDisplay) && permitted(),
  )
}

/** No clamping or hidden textarea. Existing caller must still recheck actual selected range. */
export function selectTextareaSurface(
  element: HTMLTextAreaElement,
  expectedDisplay: string,
  range: DraftRange,
  permitted: () => boolean,
  direction?: DraftDirection,
): boolean {
  if (!validDraftRange(expectedDisplay, range) || !sameDisplay(element, expectedDisplay))
    return false
  const allowed = () => sameDisplay(element, expectedDisplay) && permitted()
  return direction === undefined
    ? invokePositionAction(
        element,
        () => element.setSelectionRange,
        allowed,
        range.start,
        range.end,
      )
    : invokePositionAction(
        element,
        () => element.setSelectionRange,
        allowed,
        range.start,
        range.end,
        direction,
      )
}

export function matchesTextareaRange(
  element: HTMLTextAreaElement,
  expectedDisplay: string,
  range: DraftRange,
): boolean {
  const reading = readTextareaSurface(element, expectedDisplay)
  return reading !== null && sameDraftRange(reading.range, range)
}
