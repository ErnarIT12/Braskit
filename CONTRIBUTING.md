# Contributing to Braskit

Use Node.js 26.13 or later, pnpm 12.23.0 and Git 2.56 or later. Create a topic branch from an up-to-date `main` and run `pnpm install` from the repository root. The development entry point is `pnpm dev`.

## Preparing a change

Follow the [repository guidelines](AGENTS.md) for TypeScript and package boundaries. Use oxfmt for formatting and oxlint for linting. Include a regression test when a failure could go unnoticed, for example when changing how the desktop shell cleans up a child process.

Use English Conventional Commits, such as `fix(desktop): close the server on exit`. Keep each commit focused and include its formatting changes. For model-authored changes, add a `Co-authored-by` trailer naming the model.

After staging your change, run `pnpm check:repo`. In the pull-request check job, the privacy scan
compares the final proposed tree with its base and runs before repository diagnostics, formatting,
lint and unit tests. Checkout and dependency installation happen earlier. Separate platform smoke
jobs run independently.

The scan looks for private environment files, some credential formats and selected personal email
domains in newly introduced text. Use placeholders in `.env.example` and keep real values in
ignored `.env` or `.env.*` files. Use a trusted checkout and Git installation. A checkout with
redirected metadata or object stores, configuration includes, external diff order files, or an
unsupported linked worktree cannot be scanned. Use an ordinary checkout if your worktree is not supported. If the scan is
incomplete, check the base and checkout, or split oversized changes into smaller pull requests.

The check is for accidental leaks. It does not inspect untracked files, binary contents, commit
identity or earlier history, or protect against a malicious change to the workflow or dependencies.
A pass is not a publication clearance.

## Opening a pull request

Run `pnpm check:changed` during development and `pnpm check` before requesting review. Open a pull request against `main` with an English title and description. Explain the change and record the checks you ran. Address review feedback and merge by rebase after checks pass.
