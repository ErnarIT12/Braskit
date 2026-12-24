/** A host callback or native method accessor may retire the current selection grant. */
export function invokePositionAction<T extends HTMLElement, A extends unknown[]>(
  element: T,
  method: () => (this: T, ...args: A) => void,
  permitted: () => boolean,
  ...args: A
): boolean {
  try {
    const call = method()
    if (!permitted()) return false
    Reflect.apply(call, element, args)
    return true
  } catch {
    return false
  }
}
