# Contributing to Braskit

Use Node.js 26.13 or later, pnpm 12.23.0 and Git 2.56 or later. Create a topic branch from an up-to-date `main` and run `pnpm install` from the repository root. The development entry point is `pnpm dev`.

## Preparing a change

Follow the [repository guidelines](AGENTS.md) for TypeScript and package boundaries. Use oxfmt for formatting and oxlint for linting. Include a regression test when a failure could go unnoticed, for example when changing how the desktop shell cleans up a child process.

Use English Conventional Commits, such as `fix(desktop): close the server on exit`. Keep each commit focused and include its formatting changes. For model-authored changes, add a `Co-authored-by` trailer naming the model.

## Opening a pull request

Run `pnpm check:changed` during development and `pnpm check` before requesting review. Open a pull request against `main` with an English title and description. Explain the change and record the checks you ran. Address review feedback and merge by rebase after checks pass.
