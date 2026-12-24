<img src="docs/assets/logo.svg" alt="Braskit" height="96" />

# Braskit

Braskit is a desktop workbench for local Git projects. Keep a separate layout for each project, review text and staged changes, and sketch ideas alongside your work.

[Russian](README.ru.md) · [User guide](docs/user/README.md)

## What works today

- **Project workbenches.** Open tools from the toolbar and arrange them as tabs or splits. Each project keeps its own layout. Choose **Home** to return to the current workbench’s Welcome panel without resetting its layout. The project’s Welcome panel shows its last folder check, text Review readiness, and shortcuts to existing tools. In the packaged desktop app, **Open GitHub tasks** opens the existing public task browser without automatically loading a repository. Theme, density, language, keyboard shortcuts, and saved layout presets are shared.
- **Review chat.** Optional OpenAI Review sends text only on explicit submission. It does not read project files, run commands, or edit code. Rename an idle local session and compare a saved reply with text you paste. Settings shows whether the server is configured, not whether your API account is authenticated.
- **Review activity.** Filter sessions and see recent events. In the shared workbench, opt in to a read-only status summary across projects. When the selected session's latest turn succeeded, you can check its measured input and output tokens if reported. Choose **Show recent project tokens** to see a snapshot of the latest measured Review in each contributing session of this project (up to five minutes). These counts are not costs, subscription usage, or session totals.
- **Local file drafts.** List up to 32 explicitly selected local files by name and size, then open one at a time into temporary drafts. In a registered project, create a blank text draft without a disk file. Up to six drafts may be open together. Switch between drafts, search the open drafts and jump to an exact match or a specific line and UTF-16 column, and compare each with its original. Indent, outdent or duplicate touched lines in one explicit local edit. Ordinary typing preserves line endings outside the changed displayed range, with new breaks using the original uniform style or LF for mixed/no-ending sources; comparison distinguishes line-ending-only changes. Download the active draft as a separate UTF-8 text file. In the registered project, **Download draft copy as…** allows an explicit portable suggested text/code filename, without writing to the original file or controlling the final system destination. Braskit does not write edits back to the selected files. You can explicitly prepare selected text in an empty new Review draft; only a separate Send transmits text. In the same docked project, choose a replacement target and preview an exact selection from the latest retained successful Review before explicitly applying it to the in-memory draft. Undo the last proposal while that exact draft remains unchanged.
- **Draft Coding (API).** In a registered project, select a small range in a local draft and explicitly approve a coding instruction. The optional, separately configured provider requests the selected range, then proposes one literal replacement only after you choose Continue. Preview, cancel, apply in memory or undo; download a separate draft copy. See measured input/output token counts for each completed API response when reported; totals are only shown if both responses report valid measurements. No filesystem or terminal tools, autonomous background work, or automatic application. See [configuration and data handling](docs/operations/server.md#optional-draft-coding).
- **Compare two coding proposals.** Optional parallel Draft Coding starts two independent workers on the same explicitly selected draft range with two distinct tasks and separate consent. Each Continue is explicit; compare literal proposals and apply at most one. Up to four separately billed API requests; no shell, project-file write or automatic application. [Parallel setup and limitations](docs/operations/server.md#optional-parallel-draft-coding).
- **Runs.** Inspect the current Draft Coding run for the selected project and connection with manual refresh or explicitly start local status following for up to two minutes. Across projects checks up to eight displayed registered projects on demand for this connection. Shows actual server phases, not histories, costs, a task list or a global multi-agent scheduler. With separate cross-project configuration, Shared Runs can start two independent pairs in two registered projects on explicitly pasted text. Each worker needs approval and a separate Continue; results are read-only, not file edits or autonomous background jobs. Up to eight separately billable API requests. [Cross-project configuration](docs/operations/server.md#optional-pairs-across-two-projects).
- **Sketch board.** Draw locally with freehand, rectangles and arrows, with undo and redo. The drawing board remains separate from the unmarked source preview. On a ready local PNG selection, annotate a separate thumbnail with up to 32 rectangles or arrows and explicitly prepare/download a marked copy. The original and raw preview stay unchanged. Select a rectangle on a built-in sample or an explicitly chosen PNG. For a selected local PNG, prepare a local copy of the shown preview (up to 640 pixels per side), then explicitly download it. Larger selections are downsampled; the built-in sample remains preview-only. Braskit does not capture a live browser, offer a separate full-resolution export, or send an image to an agent.
- **Public GitHub.** After you approve a repository in the packaged desktop app, browse a limited set of its public issues and pull requests without signing in, and keep a temporary local shortlist or organize its selected snapshots in a manual local planning board (To do, In progress, Done). A selected public task can be previewed and copied as untrusted metadata into an existing empty same-project Review draft, without another request or automatic send. For an explicitly selected verified open same-repository pull request, inspect the latest reported checks for its exact head commit; no overall merge/CI verdict. No private repositories, GitHub writes, or GitHub Projects synchronization.
- **Staged worktree diffs.** On supported Linux setups, inspect the staged changes of an existing linked Git worktree without modifying it. This preview is unavailable on Windows and macOS.

In **Review chat → Review activity → Parallel text review**, you can submit two texts for the same project. After you confirm, each gets its own tool-free Review session, status, and transcript. Each API request may be billed separately. For the selected project, **Recent paired reviews** shows up to eight actual accepted pairs from the local database on explicit load, including earlier launches. Braskit does not run or coordinate background coding agents.

## Run from source

Use the Node.js version in [`.node-version`](.node-version) (26.13.0), pnpm 12.23.0, and Git 2.56 or later. From the repository root in a POSIX-compatible shell:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

On Windows x64, follow the [staging guide](docs/operations/windows-stage.md) to build and run the unpacked desktop app. The GitHub panel is only available in the packaged desktop app, not in `pnpm dev` or the web client.

CI smoke-tests the staged Windows x64 app and the built, nonpackaged Linux app under Xvfb (worktree review, workspace switching, selected local files, and local run/configuration checks). The Linux test is not a packaged sandbox validation. These checks do not verify a native Linux package, a macOS build, a signed installer, or a public release.

No API key is needed to use the workbench. To enable Review, set `BRASKIT_REVIEW_API_KEY` and `BRASKIT_REVIEW_MODEL` in the server's environment before launch, then check **Settings → Connections**. OpenAI API billing is separate from a ChatGPT subscription. See [provider setup and data handling](docs/operations/server.md#optional-openai-review).

## Checks

```sh
pnpm check
pnpm --filter @braskit/e2e exec install-electron
pnpm test:e2e
```

Electron end-to-end tests require a graphical session. On headless Linux, use `xvfb-run -a pnpm test:e2e`.

[Contributing](CONTRIBUTING.md) · [Operations](docs/operations/README.md) · [Internals](docs/internals/README.md) · [Security](SECURITY.md)

Braskit is [MIT licensed](LICENSE). The [trademark policy](TRADEMARK.md) covers the name and logo.
