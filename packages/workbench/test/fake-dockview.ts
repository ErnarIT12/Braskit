// An in-memory stand-in for the parts of DockviewApi that the workbench uses. The real dockview
// needs layout boxes that jsdom does not compute, so the controller is tested against this and
// the real library is covered by the end-to-end tests.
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
  /** Makes a failing fromJSON leave a panel behind, as a library may when it stops halfway. */
  leaveHalfRestored = false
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
  /**
   * What happens to the windows of a layout given to fromJSON, which dockview opens later:
   * they open, their group falls back into the grid, or they never settle.
   */
  popoutRestoration: 'open' | 'reject' | 'hang' = 'open'
  /** The first window of a restored layout opens after this time, the next ones 100 ms apart. */
  popoutOpenDelayMs = 0
  private restoration: Promise<void> = Promise.resolve()
  private readonly restorationTimers = new Set<ReturnType<typeof setTimeout>>()
  private readonly restorationResolvers = new Set<() => void>()
  /** Groups of windows that are waiting to open; they are not in the layout until they do. */
  private readonly pendingGroups = new Set<FakeGroup>()
  /**
   * What dockview would fail on: a restoration that ran for a group that was removed meanwhile.
   * The fake throws from the timer as well, so a test cannot pass over it.
   */
  readonly violations: string[] = []

  get width(): number {
    return 800
  }
  get height(): number {
    return 600
  }

  /** Settles once every window of the last fromJSON has opened or failed to. */
  get popoutRestorationPromise(): Promise<void> {
    return this.restoration
  }
  getPopouts(): FakePopout[] {
    return [...this.popouts]
  }

  private changed(): void {
    this.layoutChange.fire({ reasons: new Set(['structure']) })
  }

  private newGroup(index?: number, attach = true): FakeGroup {
    const group: FakeGroup = {
      id: String(this.nextGroup++),
      panels: [],
      activePanel: undefined,
      element: { getRootNode: () => this },
      api: { isVisible: true, location: { type: 'grid' } },
    }
    if (attach) {
      this.groups.splice(index ?? this.groups.length, 0, group)
      this.activeGroup ??= group
    }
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

  /** Like dockview's, this does not cancel the windows that are still waiting to open. */
  clear(): void {
    this.pendingGroups.clear()
    for (const popout of this.popouts) this.closePopout(popout)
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
          data: this.groups
            .filter((group) => group.api.location.type !== 'popout')
            .map((group) => ({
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
    // Dockview cancels the windows of the previous layout first, whatever the new one is.
    this.cancelRestorations()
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
    if (failure && !isEmpty) {
      if (this.leaveHalfRestored) this.addPanel({ id: 'half-restored', component: 'welcome' })
      throw failure
    }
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
      this.restorePopouts(data)
    } catch (error) {
      this.clear()
      throw error
    }
    this.activeGroup = this.groups.find((group) => group.id === data.activeGroup) ?? this.groups[0]
    this.changed()
  }

  /** Stops the windows that wait to open; their promise settles, as dockview's does. */
  private cancelRestorations(): void {
    for (const handle of this.restorationTimers) clearTimeout(handle)
    this.restorationTimers.clear()
    for (const resolve of this.restorationResolvers) resolve()
    this.restorationResolvers.clear()
    this.restoration = Promise.resolve()
  }

  /**
   * Creates the groups of the windows at once, outside the layout, and opens each window later,
   * one after the other, as dockview does.
   */
  private restorePopouts(data: SerializedDockview): void {
    const entries = (data.popoutGroups ?? []) as unknown as Array<{
      data: { views: string[] }
    }>
    this.restoration = Promise.all(
      entries.map((entry, index) => {
        const group = this.newGroup(undefined, false)
        for (const viewId of entry.data.views) {
          const state = data.panels[viewId]
          if (state)
            this.makePanel(group, {
              id: state.id,
              component: state.contentComponent ?? '',
              ...(state.params ? { params: state.params as Record<string, unknown> } : {}),
              ...(state.title === undefined ? {} : { title: state.title }),
            })
        }
        this.pendingGroups.add(group)
        return new Promise<void>((resolve) => {
          if (this.popoutRestoration === 'hang') return
          const handle = setTimeout(
            () => {
              this.restorationTimers.delete(handle)
              this.restorationResolvers.delete(resolve)
              if (!this.pendingGroups.delete(group)) {
                const message = `window ${index} was restored for a group that is no longer there`
                this.violations.push(message)
                throw new Error(message)
              }
              this.groups.push(group)
              this.activeGroup ??= group
              // A window that fails to open leaves its group in the grid.
              if (this.popoutRestoration === 'open') this.openPopout({} as Document, group)
              else this.changed()
              resolve()
            },
            this.popoutOpenDelayMs + index * 100,
          )
          this.restorationTimers.add(handle)
          this.restorationResolvers.add(resolve)
        })
      }),
    ).then(() => undefined)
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

// Kept apart so that this file stays within the length limit; tests import everything from here.
export { createMemoryStorage, trackListeners, useFakeTimersForUi } from './helpers.ts'
