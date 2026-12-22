<img src="docs/assets/logo.svg" alt="Braskit" height="96" />

# Braskit

An experimental desktop workbench with a separate, customizable layout for each project. [Русский](README.ru.md)

## What works today

- **Project workbenches.** Open a local project, arrange panels as tabs or splits, and save the layout. Theme, density, keyboard shortcuts, and layout presets are shared across projects.
- **Text review.** The optional OpenAI Review panel keeps review conversations and lets you compare a saved reply with text you paste. It sends submitted text to the OpenAI API. It cannot run commands, read project files, or edit code. API billing is separate from a ChatGPT subscription.
- **Staged changes on Linux.** Attach an existing Git worktree and inspect its staged diff without writing to it. This feature is unavailable on Windows.

## Run from source

Use Node.js 26.13.0, pnpm 12.23.0, and Git 2.56 or later. In a POSIX-compatible shell, run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

On Windows x64, follow [the staging guide](docs/operations/windows-stage.md) to build and launch the portable desktop layout. It is not a signed installer or a public release.

To enable optional text review, set `BRASKIT_REVIEW_API_KEY` and `BRASKIT_REVIEW_MODEL` in your environment before launching Braskit. The workbench itself does not need a key. Never commit a key or include it in a bug report.

## Checks

```sh
pnpm check
pnpm --filter @braskit/e2e exec install-electron
pnpm test:e2e
```

Electron end-to-end tests require a graphical session. On headless Linux, run `xvfb-run -a pnpm test:e2e`.

[User guide](docs/user/README.md) · [Contributing](CONTRIBUTING.md) · [Operations](docs/operations/README.md) · [Internals](docs/internals/README.md) · [Security](SECURITY.md)

The code is [MIT licensed](LICENSE). The [trademark policy](TRADEMARK.md) covers the project name and logo.
