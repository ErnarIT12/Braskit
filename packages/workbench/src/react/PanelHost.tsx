import { Button } from '@braskit/ui'
import type { DockviewPanelApi } from 'dockview-react'
import {
  Component,
  useEffect,
  useMemo,
  useRef,
  type ErrorInfo,
  type ReactElement,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { AnyPanelDef, PanelHostApi } from '../panels.ts'

/** The part of the dockview panel api that a hosted panel depends on. */
export type PanelApiLike = Pick<
  DockviewPanelApi,
  | 'id'
  | 'title'
  | 'setTitle'
  | 'close'
  | 'updateParameters'
  | 'onWillFocus'
  | 'location'
  | 'onDidLocationChange'
  | 'isVisible'
  | 'onDidVisibilityChange'
>

export type PanelHostProps = { def: AnyPanelDef; api: PanelApiLike; params: unknown }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function CrashedPanel({ reload }: { reload(): void }): ReactElement {
  const { t } = useTranslation()
  return (
    <div
      role="alert"
      className="grid place-content-center justify-items-start gap-(--bk-space-3) p-(--bk-space-4) text-sm"
      data-testid="panel-crashed"
    >
      <p className="font-semibold text-error">{t('workbench.panel.crashed')}</p>
      <Button variant="secondary" onClick={reload}>
        {t('workbench.panel.reload')}
      </Button>
    </div>
  )
}

type BoundaryState = { failed: boolean; attempt: number }

/** Keeps a failing panel from taking down its neighbours and offers to mount it again. */
class PanelBoundary extends Component<{ panelType: string; children: ReactNode }, BoundaryState> {
  override state: BoundaryState = { failed: false, attempt: 0 }

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`Panel "${this.props.panelType}" crashed`, error, info.componentStack)
  }

  private reload = (): void => {
    this.setState((state) => ({ failed: false, attempt: state.attempt + 1 }))
  }

  override render(): ReactNode {
    if (this.state.failed) return <CrashedPanel reload={this.reload} />
    // A new key mounts the panel from scratch, so it forgets the state that made it fail.
    return (
      <div key={this.state.attempt} className="size-full">
        {this.props.children}
      </div>
    )
  }
}

type PanelProps = { def: AnyPanelDef; params: unknown; panelId: string; api: PanelHostApi }

/** Parses inside the boundary, so params that no longer fit the schema crash the panel only. */
function Panel({ def, params, panelId, api }: PanelProps): ReactElement {
  // Dockview passes {} to a panel that was saved without params.
  const parsed = useMemo(() => def.params.parse(params ?? {}), [def, params])
  const Component = def.component
  return <Component params={parsed} panelId={panelId} api={api} />
}

/** Renders a registered panel inside a dockview panel. */
export function PanelHost({ def, api, params }: PanelHostProps): ReactElement {
  const { t } = useTranslation()
  // Once the panel has set a title itself, the host stops translating it.
  const ownsTitle = useRef(false)
  const hostApi = useMemo<PanelHostApi>(
    () => ({
      setTitle(title) {
        ownsTitle.current = true
        api.setTitle(title)
      },
      close: () => api.close(),
      updateParams(next) {
        if (isRecord(next)) api.updateParameters(next)
      },
      windowLocation: {
        isPoppedOut: () => api.location.type === 'popout',
        onChange(listener) {
          const sub = api.onDidLocationChange((evt) => listener(evt.location.type === 'popout'))
          return () => sub.dispose()
        },
      },
      panelVisibility: {
        isVisible: () => api.isVisible,
        onChange(listener) {
          const sub = api.onDidVisibilityChange((evt) => listener(evt.isVisible))
          return () => sub.dispose()
        },
      },
    }),
    [api],
  )
  // A saved layout keeps the titles of the language it was saved in. The panel's own effects run
  // before this one, so a panel that sets a title on mount is already marked as its owner.
  useEffect(() => {
    if (ownsTitle.current) return
    const title = def.title(t)
    if (api.title !== title) api.setTitle(title)
  }, [def, t, api])
  // Dockview focuses its own element when a group is activated; the panel takes focus into its
  // content, so that the keys of the panel work right after switching groups.
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const subscription = api.onWillFocus(() => host.current?.focus())
    return () => subscription.dispose()
  }, [api])
  return (
    <div
      ref={host}
      tabIndex={-1}
      className="size-full overflow-auto outline-none"
      data-panel-type={def.type}
    >
      <PanelBoundary panelType={def.type}>
        <Panel def={def} params={params} panelId={api.id} api={hostApi} />
      </PanelBoundary>
    </div>
  )
}
