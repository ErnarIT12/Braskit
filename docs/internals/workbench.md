# Workbench

`@braskit/workbench` is the window layout of the client: panels in dockview groups, layout presets, commands, keyboard shortcuts and the command palette. The package root holds the parts that do not need a DOM. `@braskit/workbench/react` holds the `Workbench` component and everything that talks to dockview. Import `@braskit/workbench/dockview-theme.css` once in the client's stylesheet; the stylesheet includes dockview's own styles.

The applications supply the panels, commands, shortcuts and presets. The workbench supplies the rest and owns what is saved in the layout and preset storage keys.

## Panels

A panel is defined with `definePanel`: a type, a title, an icon, a component, a zod schema for its params and optional commands and shortcuts. Types are lower case words separated by dots or hyphens, and the registry rejects duplicates.

- `multiInstance` allows several panels of one type. Opening a single-instance panel that is already open focuses it. The id of a new panel is the type, then `type-2`, `type-3` and so on.
- `defaultPlacement` decides where `openPanel` puts a new panel relative to the active panel: `center` joins its group, the other values split off a new group on that side.
- `PanelHost` parses the params inside an error boundary. A panel that throws, or whose saved params no longer fit its schema, shows a fallback with a reload button and leaves the other panels running.
- A panel that never sets a title gets the title of its definition, translated again when the language changes. After `api.setTitle` the host stops touching the title.
- The host element takes focus when dockview moves focus to the panel.

Panels read the workbench through `useWorkbench()`: the command api, the platform, the settings store, all commands, the resolved shortcuts and the presets. The hook throws outside a `Workbench`.

## Layout

The saved layout is an envelope `{ version, preset, workspaceId, dockview }`. `preset` names the preset that was applied last, or is null. `dockview` is dockview's own serialization, including the windows of popped out groups.

Reading goes through `migrateLayout`. A version above the current one is refused, a missing or invalid version is refused, and an older version runs through the migrations one step at a time: each migration takes the raw object of version `from` and returns the object of version `from + 1`. A failing migration or a result that does not fit the schema is refused.

### Placeholders

A saved panel that the registry cannot render, because its type is unknown or its params no longer fit, becomes a `workbench.unavailable` panel. The placeholder keeps the original type, params and title in its own params, shows why the panel is missing and offers to close it. Once the registry can render the panel again, the next restore turns the placeholder back. Nothing is lost while a panel is unavailable.

### Restoring and saving

`start()` reads the saved layout and the saved presets, applies the presets first so that panels created by the layout can already see them, and then the layout. Without a usable layout the default preset is built. A layout that was read but not used is first copied under `layout.main.unrestored` (and the presets under `presets.unrestored`). Saving stays off until that copy has succeeded, and stays off for good when the stored value could not be read at all, so a bad moment never overwrites what the user had. A file that was corrupt on disk has already been set aside by the storage.

`start()` runs once: a second call returns the same promise, and a controller that was disposed does not start. A layout that was restored is not written back; the next change saves it. Only a default layout that replaces a saved one is written at once.

Dockview opens the windows of a saved layout one after another, some time after `fromJSON`, and lists a window in its serialization only once it is open. Until every window has opened or failed to, the controller writes nothing, so the stored layout stays complete. It then saves once, which also keeps the groups that dockview put back into the grid for a window that did not open. If the windows have not settled after ten seconds, saving resumes anyway.

Changes of the layout are written 300 ms after they stop. Presets are written at once. `flush()` writes pending values, and the component calls it when the page is hidden and when it is disposed.

Windows of popped out groups close together with the page, and dockview reports each close as a change. On `beforeunload` the controller therefore saves the current layout, windows included, and keeps saving off for one second. If the page stays open after all, saving resumes.

### Notices

The controller reports what went wrong through `onNotice` and never throws for it. The application decides how to show it.

| Kind                     | Detail                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `layout_restore_failed`  | `corrupt`, `not_an_object`, `newer_version`, `invalid`, `migration_failed` or `unreadable` |
| `panels_unavailable`     | The panel types that became placeholders, separated by commas                              |
| `presets_restore_failed` | `corrupt`, `invalid` or `unreadable`                                                       |

## Presets

A built-in preset has an id, a translated title and a `build` function that adds panels through a layout builder; a panel is placed relative to one added earlier. A builder throws when a type is unknown or its params do not fit, so a broken preset fails loudly instead of leaving a half built layout.

A user preset is a saved envelope with a generated id, a name of 1 to 60 characters and a creation time. Presets are ordered built-in first, then user presets, oldest first.

- `applyPreset` replaces the layout and saves it. If dockview refuses a saved preset, the previous layout comes back and the notice `layout_restore_failed` with detail `invalid` is sent.
- `resetLayout` applies the default preset.
- `applyPresetAt(n)` applies the n-th preset in that order, and does nothing when there is none.
- `saveLayoutAsPreset(name)` stores the current layout; an empty or too long name stores nothing.

## Commands and shortcuts

A command has an id, a translated title, an optional category, an optional `when` that hides it, and a `run` function that receives the workbench api, the translator and the application's services. The registry holds the built-in commands first, then those of the application, then those of the panels.

The built-in commands and their default shortcuts:

| Command                                       | Shortcut           | Active in text fields |
| --------------------------------------------- | ------------------ | --------------------- |
| Open the command palette                      | Mod+K, Mod+Shift+P | yes                   |
| Apply the n-th layout (1–9)                   | Ctrl+Alt+n         | no                    |
| Focus the next group                          | F6                 | yes                   |
| Focus the previous group                      | Shift+F6           | yes                   |
| Pop out the active group                      | none               | n/a                   |
| Reset the layout, save the layout as a preset | none               | n/a                   |

`Mod` is Meta on macOS and Ctrl elsewhere.

### Keyboard layouts

Letters and digits are read from the physical key (`event.code`), so a shortcut works on any layout; Ctrl+Shift+P opens the palette on a Russian layout too. AltGr never forms a chord, because Windows reports it as Ctrl+Alt while the user types a character. Keys on the numeric keypad and events during text composition are ignored.

A binding with `when: 'not-editable'` stays silent while focus is in a text field, select or editable element, so that typing keeps working on layouts that produce characters with Ctrl+Alt.

The user overrides shortcuts in the settings. An override comes first, so it wins over a default with the same chord, and a null key removes the shortcut. An override that is not a valid chord leaves the defaults of its command in place. Chords shared by several commands are reported as conflicts, and invalid ones are listed.

### Dispatching

Shortcuts are handled by one capturing `keydown` listener on every window: the main one and each popout. The listener set follows the popouts as they open and close. An event whose default was already prevented is skipped; a recorder that captures a new shortcut relies on this by preventing the default. When a command runs, the event is stopped and its default is prevented. While a dialog is open only the palette shortcut is claimed, and it does nothing, so the browser does not take it either.

## Command palette

The palette lists commands, panels and layouts. It does not list itself or the numbered layout slots, hides commands whose `when` is false, and shows each command's shortcut. Panels appear as "Open: title"; a panel whose params have no valid default is left out, because it could not be opened by name. Layouts appear as "Layout: title".

The last ten items that were run come first, newest first, and are kept in the settings. Matching is fuzzy over titles.

### Focus

Dialogs return focus to where it was before they opened, including when it was in a popout window. The palette runs the chosen item only after focus has been restored, so a command that moves focus itself, such as opening a panel, is not overridden.

## Appearance

The `data-theme`, `data-density` and `lang` attributes of every window's root element follow the settings and the interface language. The theme `system` follows the colour scheme of the operating system and updates when it changes. A popout window gets the same attributes as soon as it opens. The dockview theme class `dockview-theme-braskit` maps dockview's variables to the design tokens, so both colour schemes and both densities apply to the layout.

## Popout windows

`popoutActiveGroup` moves the active group of the grid or a floating group into its own window, loaded from `/popout.html`. That page is static: it carries the same content security policy as the main page and runs no script; dockview fills it from the main window.

Limitations of the windows:

- A tab can be dragged back from a popout onto the content area of a group, but not onto the tab strip: dropping there has no effect.
- Chromium writes `ResizeObserver loop completed with undelivered notifications.` to the console after a popout closes. It is harmless. Tests that collect console errors must skip exactly this message.
- Dialogs, including the palette, open in the main window even when they are started from a popout; focus returns to the popout afterwards.
- Panels render in the main window's React tree and are only attached to the other document, so a panel that uses `window` or `document` globals sees the main window's.
- If the browser blocks the new window, the failure is logged to the console and the layout does not change.
