# Working on Braskit

Braskit is a desktop IDE for coordinating coding agents. In the workspace layout, `apps/` holds the desktop shell, web client and local server. Shared libraries belong in `packages/`, repository tooling in `scripts/` and end-to-end tests in `tests/e2e/`.

## Development commands

Run commands from the repository root.

| Command              | Purpose                            |
| -------------------- | ---------------------------------- |
| `pnpm install`       | Install workspace dependencies.    |
| `pnpm check`         | Run the full repository checks.    |
| `pnpm check:changed` | Run checks scoped to changes.      |
| `pnpm dev`           | Start the development environment. |

## Code and tests

Use strict TypeScript and ESM. Include the `.ts` extension on relative TypeScript imports. Use `unknown` and narrow it at input boundaries. Avoid `any`.

Name workspace packages `@braskit/*`. Import declared dependencies through their exports. Keep dependencies one-way, with applications depending on shared packages. Keep `packages/contracts` independent of Node.js and DOM APIs so the server and client can share protocol definitions.

Commit tests where a silent regression would be costly, especially for protocol validation, security boundaries, Windows paths and process cleanup.

## Changes and review

Use English Conventional Commits. Each commit should contain one logical change and its formatting. Avoid empty commits and formatting-only commits. Include a `Co-authored-by` trailer identifying the authoring model in each model-authored commit.

Submit all changes through pull requests, write their titles and descriptions in English and use rebase merging. Never commit plans, research notes, or agent scratch files. Keep secrets out of the repository.
