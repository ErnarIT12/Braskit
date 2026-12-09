// An in-memory stand-in for the parts of DockviewApi that the workbench uses. The real dockview
// needs layout boxes that jsdom does not compute, so the controller is tested against this and
// the real library is covered by the end-to-end tests.
import type { StorageRead } from '@braskit/contracts'
import { vi } from 'vitest'
import type { DockviewApi, IDockviewPanelProps, SerializedDockview } from 'dockview-react'
import {
  createElement,
  useEffect,
  useReducer,
  useRef,
  useState,
  type FunctionComponent,
  type ReactElement,
} from 'react'

type Disposable = { dispose(): void }

export class FakeEmitter<T> {
  readonly listeners = new Set<(value: T) => void>()
  readonly event = (listener: (value: T) => void): Disposable => {
    this.listeners.add(listener)
    return { dispose: () => this.listeners.delete(listener) }
  }
  fire(value: T): void {
    for (const listener of Array.from(this.listeners)) listener(value)
  }
}

type Direction = 'left' | 'right' | 'above' | 'below' | 'within'

export type FakePanel = {
  id: string
  group: FakeGroup
  params: Record<string, unknown> | undefined
  title: string | undefined
  api: {
    id: string
    component: string
    readonly title: string | undefined
    readonly isActive: boolean
    setTitle(title: string): void
    setActive(): void
    close(): void
    updateParameters(params: Record<string, unknown>): void
    onWillFocus(listener: () => void): Disposable
  }
  focus(): void
}

export type FakeGroup = {
  id: string
  panels: FakePanel[]
  activePanel: FakePanel | undefined
  element: { getRootNode(): unknown }
  api: { isVisible: boolean; location: { type: 'grid' | 'floating' | 'popout' } }
}

export type FakePopout = { id: string; group: FakeGroup; window: { document: Document } }

/** Which panel components the layout may name; unknown ones make fromJSON throw like dockview. */
export type FakeOptions = { knownComponents?: readonly string[] }

export class FakeDockview {
  groups: FakeGroup[] = []
  activeGroup: FakeGroup | undefined
  /** When set, fromJSON clears the layout and throws it. */
  failFromJSON: Error | undefined
  /** Like failFromJSON for the next call only. */
  failNextFromJSON: Error | undefined
  readonly fromJSONCalls: SerializedDockview[] = []
  readonly popoutCalls: Array<{ group: FakeGroup; options: unknown }> = []
  readonly focused: string[] = []
  popouts: FakePopout[] = []
  readonly layoutChange = new FakeEmitter<unknown>()
  readonly popoutAdded = new FakeEmitter<FakePopout>()
  readonly popoutRemoved = new FakeEmitter<FakePopout>()
  readonly onDidLayoutChange = this.layoutChange.event
  readonly onDidAddPopoutGroup = this.popoutAdded.event
  readonly onDidRemovePopoutGroup = this.popoutRemoved.event
  private nextGroup = 1
  private readonly known: readonly string[] | undefined

  constructor(options: FakeOptions = {}) {
    this.known = options.knownComponents
  }

  get panels(): FakePanel[] {
    return this.groups.flatMap((group) => group.panels)
  }
  get activePanel(): FakePanel | undefined {
    return this.activeGroup?.activePanel
  }
  getPanel(id: string): FakePanel | undefined {
    return this.panels.find((panel) => panel.id === id)
  }
  /** Settles once the windows of the last fromJSON are open; the fake opens them at once. */
  get popoutRestorationPromise(): Promise<void> {
    return Promise.resolve()
  }
  get width(): number {
    return 800
  }
  get height(): number {
    return 600
  }
  getPopouts(): FakePopout[] {
    return [...this.popouts]
  }

  private changed(): void {
    this.layoutChange.fire({ reasons: new Set(['structure']) })
  }

  private newGroup(index?: number): FakeGroup {
    const group: FakeGroup = {
      id: String(this.nextGroup++),
      panels: [],
      activePanel: undefined,
      element: { getRootNode: () => this },
      api: { isVisible: true, location: { type: 'grid' } },
    }
    this.groups.splice(index ?? this.groups.length, 0, group)
    this.activeGroup ??= group
    return group
  }

  private makePanel(
    group: FakeGroup,
    spec: { id: string; component: string; params?: Record<string, unknown>; title?: string },
  ): FakePanel {
    if (this.known && !this.known.includes(spec.component))
      throw new Error(`Cannot find component '${spec.component}'`)
    const panel: FakePanel = {
      id: spec.id,
      group,
      params: spec.params,
      title: spec.title,
      api: undefined as never,
      focus: () => {
        this.focused.push(spec.id)
        willFocus.fire()
        panel.api.setActive()
      },
    }
    const willFocus = new FakeEmitter<void>()
    // isActive reads the live state of the fake, so it is attached below as a getter.
    const api = {
      id: spec.id,
      component: spec.component,
      get title() {
        return panel.title
      },
      setTitle: (title) => {
        panel.title = title
        this.changed()
      },
      setActive: () => {
        panel.group.activePanel = panel
        this.activeGroup = panel.group
        this.changed()
      },
      close: () => this.removePanel(panel),
      updateParameters: (params) => {
        panel.params = { ...panel.params, ...params }
        this.changed()
      },
      onWillFocus: willFocus.event,
    } as FakePanel['api']
    Object.defineProperty(api, 'isActive', {
      get: () => panel.group.activePanel === panel && this.activeGroup === panel.group,
    })
    panel.api = api
    group.panels.push(panel)
    group.activePanel = panel
    return panel
  }

  addPanel(options: {
    id: string
    component: string
    params?: Record<string, unknown>
    title?: string
    position?: { referencePanel: string | FakePanel; direction?: Direction }
  }): FakePanel {
    if (this.getPanel(options.id)) throw new Error(`panel with id ${options.id} already exists`)
    const reference =
      typeof options.position?.referencePanel === 'string'
        ? this.getPanel(options.position.referencePanel)
        : options.position?.referencePanel
    const direction = options.position?.direction ?? 'within'
    let group: FakeGroup
    if (reference && direction !== 'within') {
      const at = this.groups.indexOf(reference.group)
      group = this.newGroup(direction === 'left' || direction === 'above' ? at : at + 1)
    } else group = reference?.group ?? this.activeGroup ?? this.newGroup()
    const panel = this.makePanel(group, options)
    this.activeGroup = group
    this.changed()
    return panel
  }

  removePanel(panel: FakePanel): void {
    const group = panel.group
    group.panels = group.panels.filter((candidate) => candidate !== panel)
    group.activePanel = group.panels.at(-1)
    if (group.panels.length === 0) {
      this.groups = this.groups.filter((candidate) => candidate !== group)
      if (this.activeGroup === group) this.activeGroup = this.groups[0]
    }
    this.changed()
  }

  clear(): void {
    this.groups = []
    this.activeGroup = undefined
    this.changed()
  }

  toJSON(): SerializedDockview {
    const panels: Record<string, unknown> = {}
    for (const panel of this.panels)
      panels[panel.id] = {
        id: panel.id,
        contentComponent: panel.api.component,
        ...(panel.title === undefined ? {} : { title: panel.title }),
        ...(panel.params === undefined ? {} : { params: panel.params }),
      }
    const json = {
      grid: {
        root: {
          type: 'branch',
          data: this.groups.map((group) => ({
            type: 'leaf',
            size: 100,
            data: {
              id: group.id,
              views: group.panels.map((panel) => panel.id),
              ...(group.activePanel ? { activeView: group.activePanel.id } : {}),
            },
          })),
        },
        width: 800,
        height: 600,
        orientation: 'HORIZONTAL',
      },
      panels,
      ...(this.popouts.length === 0
        ? {}
        : {
            popoutGroups: this.popouts.map((popout) => ({
              data: {
                id: popout.group.id,
                views: popout.group.panels.map((panel) => panel.id),
              },
              gridReferenceGroup: popout.group.id,
              position: { left: 100, top: 100, width: 640, height: 480 },
            })),
          }),
      ...(this.activeGroup ? { activeGroup: this.activeGroup.id } : {}),
    }
    return json as unknown as SerializedDockview
  }

  fromJSON(data: SerializedDockview): void {
    this.fromJSONCalls.push(data)
    this.clear()
    const leaves = (
      data.grid.root as unknown as {
        data: Array<{ data: { id: string; views: string[]; activeView?: string } }>
      }
    ).data
    // An empty layout is how the controller clears dockview, so injected failures spare it.
    const isEmpty = leaves.length === 0 && (data.popoutGroups ?? []).length === 0
    const failure = this.failNextFromJSON ?? this.failFromJSON
    if (!isEmpty) this.failNextFromJSON = undefined
    if (failure && !isEmpty) throw failure
    try {
      for (const leaf of leaves) {
        const group = this.newGroup()
        for (const viewId of leaf.data.views) {
          const state = data.panels[viewId]
          if (!state) continue
          this.makePanel(group, {
            id: state.id,
            component: state.contentComponent ?? '',
            ...(state.params ? { params: state.params as Record<string, unknown> } : {}),
            ...(state.title === undefined ? {} : { title: state.title }),
          })
        }
        const active = group.panels.find((panel) => panel.id === leaf.data.activeView)
        group.activePanel = active ?? group.panels.at(-1)
      }
    } catch (error) {
      this.clear()
      throw error
    }
    this.activeGroup = this.groups.find((group) => group.id === data.activeGroup) ?? this.groups[0]
    this.changed()
  }

  activateNext(): void {
    this.step(1)
  }
  activatePrevious(): void {
    this.step(-1)
  }
  private step(delta: number): void {
    if (!this.activeGroup) return
    const at = this.groups.indexOf(this.activeGroup)
    this.activeGroup = this.groups[(at + delta + this.groups.length) % this.groups.length]
    this.changed()
  }

  addPopoutGroup(group: FakeGroup, options?: unknown): Promise<boolean> {
    this.popoutCalls.push({ group, options })
    return Promise.resolve(true)
  }

  /** Simulates a popout window opening with the given document. */
  openPopout(document: Document, group: FakeGroup | undefined = this.groups[0]): FakePopout {
    if (!group) throw new Error('No group to pop out')
    const popout: FakePopout = { id: group.id, group, window: { document } }
    this.popouts.push(popout)
    group.api.location = { type: 'popout' }
    this.changed()
    this.popoutAdded.fire(popout)
    return popout
  }
  closePopout(popout: FakePopout): void {
    this.popouts = this.popouts.filter((candidate) => candidate !== popout)
    popout.group.api.location = { type: 'grid' }
    this.changed()
    this.popoutRemoved.fire(popout)
  }

  /** Counts what a leak would leave behind. */
  subscriptions(): number {
    return (
      this.layoutChange.listeners.size +
      this.popoutAdded.listeners.size +
      this.popoutRemoved.listeners.size
    )
  }
}

export function asDockviewApi(fake: FakeDockview): DockviewApi {
  return fake as unknown as DockviewApi
}

/** Dockview instances that FakeDockviewReact created, oldest first. */
export const mounted: FakeDockview[] = []

type FakeReactProps = {
  components: Record<string, FunctionComponent<IDockviewPanelProps>>
  onReady(event: { api: DockviewApi }): void
  theme?: { name: string; className: string }
}

/** Replaces DockviewReact in component tests. It renders the panels the fake holds. */
export function FakeDockviewReact(props: FakeReactProps): ReactElement {
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  const fake = useFake(props, rerender)
  return createElement(
    'div',
    { 'data-testid': 'fake-dockview', 'data-theme-class': props.theme?.className },
    fake.panels.map((panel) => {
      const Component = props.components[panel.api.component]
      return createElement(
        'div',
        { key: panel.id, 'data-panel-id': panel.id },
        Component
          ? createElement(Component, {
              api: panel.api as unknown as IDockviewPanelProps['api'],
              containerApi: asDockviewApi(fake),
              params: panel.params ?? {},
            })
          : null,
      )
    }),
  )
}

function useFake(props: FakeReactProps, rerender: () => void): FakeDockview {
  const [fake] = useState(
    () => new FakeDockview({ knownComponents: Object.keys(props.components) }),
  )
  // Like dockview, which keeps its instance through the remount of strict mode, the fake reports
  // ready once per instance, however often the effect runs.
  const reported = useRef(false)
  useEffect(() => {
    const subscription = fake.onDidLayoutChange(rerender)
    if (!reported.current) {
      reported.current = true
      mounted.push(fake)
      props.onReady({ api: asDockviewApi(fake) })
    }
    return () => subscription.dispose()
    // Dockview reports ready once, whatever the props do afterwards.
  }, [])
  return fake
}

/** A ClientStorage that keeps values in memory and records the order of writes. */
export function createMemoryStorage(initial: Record<string, StorageRead> = {}) {
  const values = new Map<string, StorageRead>(Object.entries(initial))
  const storage = {
    writes: [] as Array<[string, unknown]>,
    /** Keys whose writes reject. */
    failing: new Set<string>(),
    /** Keys whose reads reject. */
    unreadable: new Set<string>(),
    get(key: string): Promise<StorageRead> {
      if (storage.unreadable.has(key)) return Promise.reject(new Error('unreadable'))
      return Promise.resolve(values.get(key) ?? { kind: 'missing' })
    },
    set(key: string, value: unknown): Promise<void> {
      if (storage.failing.has(key)) return Promise.reject(new Error('disk full'))
      storage.writes.push([key, value])
      values.set(key, { kind: 'value', value })
      return Promise.resolve()
    },
    /** What is stored under the key, or undefined. */
    read(key: string): unknown {
      const stored = values.get(key)
      return stored?.kind === 'value' ? stored.value : undefined
    },
    keysWritten: () => storage.writes.map(([key]) => key),
  }
  return storage
}

/**
 * Fake timers that Testing Library recognises: it only advances them for its own waits when a
 * global named `jest` says so.
 */
export function useFakeTimersForUi(): () => void {
  vi.useFakeTimers()
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) })
  return () => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
}

/** Counts the listeners of the given types that are still attached to the targets. */
export function trackListeners(targets: EventTarget[], types: readonly string[]) {
  let active = 0
  const spies = targets.flatMap((target) => {
    // The target's own methods: jsdom's window is not an instance of Node's EventTarget.
    const add = target.addEventListener.bind(target)
    const remove = target.removeEventListener.bind(target)
    return [
      vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
        if (types.includes(type)) active++
        add(type, listener, options)
      }),
      vi.spyOn(target, 'removeEventListener').mockImplementation((type, listener, options) => {
        if (types.includes(type)) active--
        remove(type, listener, options)
      }),
    ]
  })
  return { active: () => active, restore: () => spies.forEach((spy) => spy.mockRestore()) }
}
