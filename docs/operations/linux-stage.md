# Private Linux x64 desktop preview

The stage is a directory with the ordinary Braskit desktop app. This is an unsigned private QA stage, not an installer,
public release, terminal pilot or project reader. Use a supported Linux x64
machine with normal Electron desktop libraries, an ordinary account, and a
working Chromium sandbox. No root, setuid helper, host policy changes, alternate
runtime, or sandbox-disabling flags are supported. macOS remains a development
target; this recipe does not produce or test a Mac package. Windows keeps its
existing staging command.

From a trusted, clean checkout with the pinned Node and pnpm toolchain, build
the web and desktop outputs. Supply both official release archives as local,
canonical files with their original names. The staging script never downloads
or runs an archive. It checks both pinned SHA-256 values before extracting them.
The private Linux CI job may fetch those two archives from the official URLs.

- [Node 26.13.0 Linux x64 archive checksums](https://nodejs.org/download/release/v26.13.0/SHASUMS256.txt)
- [Electron 45.6.1 release assets and checksums](https://github.com/electron/electron/releases/expanded_assets/v45.6.1)

```sh
pnpm install --frozen-lockfile
pnpm --filter @braskit/web build
pnpm --filter @braskit/desktop build
pnpm --filter @braskit/desktop stage:linux "/absolute/new/Braskit Linux" \
  "/absolute/inputs/node-v26.13.0-linux-x64.tar.xz" \
  "/absolute/inputs/electron-v45.6.1-linux-x64.zip"
"/absolute/new/Braskit Linux/Braskit"
```

Choose a new output directory outside the build inputs. On failure an incomplete
directory may remain; diagnose the error and retry into a new one. The launcher
only becomes executable after all required payloads and the app manifest have
been staged. This uses the standard Python 3 archive modules on the build host;
no Python interpreter is shipped or used at application startup.

In the private repository, same-repository CI uses the same launcher, outside the checkout with an isolated home,
no installed tools on its PATH and no paid provider key. It checks that a
sandboxed renderer and the bundled Node server are actually running, edits a
local draft without changing the original, and checks project layouts after a
restart. A host that cannot start the sandbox or provide its kernel evidence
does not pass this gate. Passing this smoke test is not a security review of
the entire system or validation of any terminal / file-explorer prototype.
