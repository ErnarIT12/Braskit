/**
 * Final DOM proofs use captured host intrinsics, not another user-overridable
 * own accessor or route call. Capture before the last route/host probe.
 */
export function captureNewDraftControl(root: HTMLElement, control: HTMLElement): () => boolean {
  try {
    const connected = Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected')?.get
    const documentOf = Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument')?.get
    const parent = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement')?.get
    const disabled = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled')?.get
    const docVisibility = Object.getOwnPropertyDescriptor(
      Document.prototype,
      'visibilityState',
    )?.get
    const contains = Node.prototype.contains
    const closest = Element.prototype.closest
    const computedStyle = window.getComputedStyle
    const property = CSSStyleDeclaration.prototype.getPropertyValue
    const button = control instanceof HTMLButtonElement
    if (!connected || !documentOf || !parent || !docVisibility || (button && !disabled))
      return () => false
    const mounted = () =>
      Reflect.apply(connected, root, []) === true &&
      Reflect.apply(connected, control, []) === true &&
      Reflect.apply(documentOf, root, []) === window.document &&
      Reflect.apply(documentOf, control, []) === window.document &&
      Reflect.apply(contains, root, [control]) === true
    return () => {
      try {
        if (
          !mounted() ||
          (button && Reflect.apply(disabled!, control, []) === true) ||
          Reflect.apply(docVisibility, window.document, []) !== 'visible' ||
          Reflect.apply(closest, control, ['[hidden]']) !== null
        )
          return false
        for (
          let node: HTMLElement | null = control;
          node;
          node = Reflect.apply(parent, node, []) as HTMLElement | null
        ) {
          const style = Reflect.apply(computedStyle, window, [node]) as CSSStyleDeclaration
          const display = Reflect.apply(property, style, ['display'])
          const visibility = Reflect.apply(property, style, ['visibility'])
          if (display === 'none' || visibility === 'hidden' || visibility === 'collapse')
            return false
        }
        return mounted()
      } catch {
        return false
      }
    }
  } catch {
    return () => false
  }
}

/** Recheck native focus after the final route callback without an instance-level accessor. */
export function captureDraftFocus(source: HTMLButtonElement): () => boolean {
  try {
    const active = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')?.get
    const connected = Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected')?.get
    if (!active || !connected) return () => false
    const body = window.document.body
    return () => {
      try {
        const node = Reflect.apply(active, window.document, [])
        return node === source || (node === body && Reflect.apply(connected, source, []) === false)
      } catch {
        return false
      }
    }
  } catch {
    return () => false
  }
}
