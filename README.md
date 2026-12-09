<img src="docs/assets/logo.svg" alt="Braskit" height="96" />

# Braskit

Arrange your workspace. Watch your agents work.

![Status: early development](https://img.shields.io/badge/status-early_development-orange)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Early development — not usable yet.** [Read in Russian](README.ru.md)

## What is Braskit?

Braskit is a desktop IDE for developers who work with several coding agents on their own subscriptions. Its design puts the editor, terminals and agent activity in one workspace.

| Workspace                                                                                                   | Agents                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dockable workspace** — Group panels as tabs, split them side by side or move a panel into its own window. | **Visual orchestration** — See who is working, which model each worker uses and what it is doing. Message any worker directly.              |
| **Worktree per task** — Give each task its own Git working directory so concurrent edits stay separate.     | **Your agents** — The design accommodates Claude Code, Codex, Gemini via Antigravity and agents that speak the Agent Client Protocol (ACP). |

## Build from source

Development requires Node.js 26.13 or later, pnpm 12 and Git. From the repository root, the development commands are:

```sh
pnpm install
pnpm dev
```

## Documentation

- [User guide](docs/user/README.md)
- [Internals](docs/internals/README.md)
- [Operations](docs/operations/README.md)

See the [contributor guide](CONTRIBUTING.md) for development practices and the [security policy](SECURITY.md) for private reporting. Braskit code uses the [MIT License](LICENSE). The [trademark policy](TRADEMARK.md) covers the project name and logo.
