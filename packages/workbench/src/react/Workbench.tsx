import type { Timers } from '@braskit/contracts'
import { DockviewReact, type DockviewApi, type IDockviewPanelProps } from 'dockview-react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FunctionComponent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import {
  createCommandRegistry,
  type CommandDef,
  type CommandServices,
  type WorkbenchApi,
} from '../commands.ts'
import { UNAVAILABLE_PANEL } from '../layout.ts'
import { resolveKeybindings, type KeybindingDef, type Platform } from '../keybindings.ts'
import type { PanelRegistry } from '../panels.ts'
import { buildPaletteItems, rememberRecent } from '../palette.ts'
import { presetOrder, type BuiltinPreset, type UserPreset } from '../presets.ts'
import type { ClientStorage } from '../storage.ts'
import type { createSettingsStore } from '../settings.ts'
import { applyAppearance, interfaceLanguage, usePrefersDark } from './appearance.ts'
import { builtinCommands, builtinKeybindings } from './builtin-commands.ts'
import {
  createWorkbenchController,
  type WorkbenchController,
  type WorkbenchNotice,
} from './controller.ts'
import { PanelHost } from './PanelHost.tsx'
import { Palette } from './Palette.tsx'
import { PromptDialog } from './PromptDialog.tsx'
import { UnavailablePanel } from './UnavailablePanel.tsx'
import { useKeybindings, useWindowDocuments } from './use-keybindings.ts'

export type WorkbenchProps = {
  registry: PanelRegistry
  commands: readonly CommandDef[]
  /** Shortcuts of the commands of the application. */
  keybindings?: readonly KeybindingDef[]
  presets: readonly BuiltinPreset[]
  defaultPresetId: string
  storage: ClientStorage
  settings: ReturnType<typeof createSettingsStore>
  services: CommandServices
  platform: Platform
  timers: Timers
  onNotice?(notice: WorkbenchNotice): void
  onLayoutDispose?(settled: Promise<void>): void
  /** Above the dock, inside the workbench, once the current layout has been restored. */
  header?: ReactNode
  /**
   * Shown below the panels, inside the workbench, so that it can use `useWorkbench()`: a status
   * bar, for one.
   */
  children?: ReactNode
}

export type WorkbenchContextValue = {
  navigationReady: boolean
  api: WorkbenchApi
  platform: Platform
  settings: WorkbenchProps['settings']
  /** Built-in commands, then those of the application, then those of the panels. */
  commands: readonly CommandDef[]
  defaultKeybindings: readonly KeybindingDef[]
  keybindings: ReturnType<typeof resolveKeybindings>
  presets: { builtin: readonly BuiltinPreset[]; user: readonly UserPreset[] }
  setUserPresets(next: readonly UserPreset[]): void
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null)

/** For panels and everything else that renders inside the workbench. */
export function useWorkbench(): WorkbenchContextValue {
  const value = useContext(WorkbenchContext)
  if (!value) throw new Error('useWorkbench must be used inside a Workbench')
  return value
}

/** The api before dockview is ready: no panel exists yet, so nothing calls it. */
const INERT_API: WorkbenchApi = {
  openPanel() {},
  applyPreset() {},
  resetLayout() {},
  openPalette() {},
  applyPresetAt() {},
  openSavePresetDialog() {},
  saveLayoutAsPreset() {},
  focusGroup() {},
  popoutActiveGroup() {},
}

/** Dockview applies this class to its root; the styles for it are in dockview-theme.css. */
const DOCKVIEW_THEME = { name: 'braskit', className: 'dockview-theme-braskit' }

/** One dockview component per registered panel type, plus the placeholder for the rest. */
function panelComponents(
  registry: PanelRegistry,
): Record<string, FunctionComponent<IDockviewPanelProps>> {
  const registered = registry
    .list()
    .map((def): [string, FunctionComponent<IDockviewPanelProps>] => [
      def.type,
      (props) => <PanelHost def={def} api={props.api} params={props.params} />,
    ])
  return Object.fromEntries([
    ...registered,
    [
      UNAVAILABLE_PANEL,
      (props: IDockviewPanelProps) => <UnavailablePanel api={props.api} params={props.params} />,
    ],
  ])
}

export function Workbench(props: WorkbenchProps): ReactElement {
  const { registry, platform } = props
  const { t, i18n } = useTranslation()
  const settings = useStore(props.settings)
  // Dockview reports ready once, so the controller reads these through refs and keeps
  // working with the latest translator and notice handler.
  const latest = useRef({ t, onNotice: props.onNotice })
  latest.current = { t, onNotice: props.onNotice }
  const [ready, setReady] = useState<{ api: DockviewApi; controller: WorkbenchController } | null>(
    null,
  )
  const controller = ready?.controller ?? null
  const [restoredController, setRestoredController] = useState<WorkbenchController | null>(null)
  const onLayoutDispose = useRef(props.onLayoutDispose)
  const [userPresets, setUserPresets] = useState<readonly UserPreset[]>([])
  const [dialog, setDialog] = useState<'palette' | 'savePreset' | null>(null)
  const documents = useWindowDocuments(ready?.api ?? null)
  const prefersDark = usePrefersDark()
  const language = interfaceLanguage(i18n.language)
  const { theme, density } = settings
  // Every window, popouts included, gets the same theme, density and language.
  useEffect(() => {
    for (const doc of documents) applyAppearance(doc, { theme, density }, language, prefersDark)
  }, [documents, theme, density, language, prefersDark])

  const components = useMemo(() => panelComponents(registry), [registry])
  const onReady = useCallback(
    ({ api }: { api: DockviewApi }) =>
      setReady({
        api,
        controller: createWorkbenchController(api, {
          registry,
          presets: props.presets,
          defaultPresetId: props.defaultPresetId,
          storage: props.storage,
          timers: props.timers,
          getT: () => latest.current.t,
          onNotice: (notice) => latest.current.onNotice?.(notice),
          ui: {
            openPalette: () => setDialog((open) => open ?? 'palette'),
            openSavePresetDialog: () => setDialog((open) => open ?? 'savePreset'),
          },
        }),
      }),
    // The first render's props are the ones dockview's single ready event uses.
    [],
  )

  // Starting waits for the commit that puts the controller into the context, so panels that
  // the restored layout creates can already use it.
  useEffect(() => {
    if (!controller) return
    const unsubscribe = controller.userPresets.subscribe(setUserPresets)
    const flush = () =>
      controller.flush().catch((error: unknown) => console.error('Cannot save the layout', error))
    window.addEventListener('pagehide', flush)
    let active = true
    controller.start().then(
      () => {
        if (active) setRestoredController(controller)
      },
      (error: unknown) => console.error('Cannot restore the layout', error),
    )
    return () => {
      active = false
      window.removeEventListener('pagehide', flush)
      unsubscribe()
      const settled = controller.dispose()
      onLayoutDispose.current?.(settled)
    }
  }, [controller])

  const commands = useMemo(
    () => [
      ...builtinCommands,
      ...props.commands,
      ...registry.list().flatMap((def) => def.commands),
    ],
    [props.commands, registry],
  )
  const defaultKeybindings = useMemo(
    () => [
      ...builtinKeybindings,
      ...(props.keybindings ?? []),
      ...registry.list().flatMap((def) => def.keybindings),
    ],
    [props.keybindings, registry],
  )
  const keybindings = useMemo(
    () => resolveKeybindings(defaultKeybindings, settings.keybindings, platform),
    [defaultKeybindings, settings.keybindings, platform],
  )
  const commandRegistry = useMemo(() => createCommandRegistry(commands), [commands])
  const { services } = props
  const runCommand = useCallback(
    (id: string): boolean => {
      const command = commandRegistry.get(id)
      if (!command || !controller) return false
      // Under a dialog only the palette key is claimed, so that the browser does not take it.
      if (dialog !== null) return id === 'workbench.palette'
      const ctx = { workbench: controller, t: latest.current.t, services }
      if (command.when?.(ctx) === false) return false
      commandRegistry.run(id, ctx).catch((error: unknown) => {
        console.error(`Command ${id} failed`, error)
      })
      return true
    },
    [commandRegistry, controller, services, dialog],
  )
  useKeybindings(documents, keybindings.bindings, runCommand)

  const paletteItems = useMemo(() => {
    if (dialog !== 'palette' || !controller) return []
    const titles = new Map<string, string>([
      ...props.presets.map((preset): [string, string] => [preset.id, preset.title(t)]),
      ...userPresets.map((preset): [string, string] => [preset.id, preset.name]),
    ])
    return buildPaletteItems({
      // The palette does not list itself, and the numbered slots duplicate the layouts below.
      commands: commands.filter(
        (command) =>
          command.id !== 'workbench.palette' && !command.id.startsWith('workbench.applyPreset.'),
      ),
      // A panel that cannot start without params cannot be opened by name.
      panels: registry.list().filter((def) => def.params.safeParse({}).success),
      presets: presetOrder(props.presets, userPresets).map(({ id }) => ({
        id,
        title: titles.get(id) ?? id,
      })),
      recent: settings.recentCommands,
      bindings: keybindings.bindings,
      platform,
      ctx: { workbench: controller, t, services },
    })
  }, [
    dialog,
    controller,
    props.presets,
    userPresets,
    commands,
    registry,
    settings.recentCommands,
    keybindings.bindings,
    platform,
    t,
    services,
  ])

  const value = useMemo<WorkbenchContextValue>(
    () => ({
      api: controller ?? INERT_API,
      navigationReady: controller !== null && restoredController === controller,
      platform,
      settings: props.settings,
      commands,
      defaultKeybindings,
      keybindings,
      presets: { builtin: props.presets, user: userPresets },
      setUserPresets: (next) => controller?.setUserPresets(next),
    }),
    [
      controller,
      restoredController,
      platform,
      props.settings,
      commands,
      defaultKeybindings,
      keybindings,
      props.presets,
      userPresets,
    ],
  )

  return (
    <WorkbenchContext value={value}>
      <div className="flex size-full flex-col">
        {controller && restoredController === controller ? props.header : null}
        <div className="min-h-0 flex-1" data-testid="workbench">
          <DockviewReact components={components} theme={DOCKVIEW_THEME} onReady={onReady} />
        </div>
        {props.children}
      </div>
      {dialog === 'palette' && (
        <Palette
          items={paletteItems}
          documents={documents}
          onRun={(item) => {
            props.settings.update({
              recentCommands: rememberRecent(props.settings.getState().recentCommands, item.id),
            })
            item.run()
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'savePreset' && (
        <PromptDialog
          title={t('workbench.savePreset.title')}
          label={t('workbench.savePreset.label')}
          maxLength={60}
          documents={documents}
          onSubmit={(name) => controller?.saveLayoutAsPreset(name)}
          onClose={() => setDialog(null)}
        />
      )}
    </WorkbenchContext>
  )
}
