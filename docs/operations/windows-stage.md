# Stage the Windows desktop locally

The Windows x64 staging task produces an unpacked desktop layout for local development and CI. It is not a signed installer or a public release. Build on Windows x64 with the Node version in `.node-version` and the pinned pnpm version in `package.json`.

From PowerShell in the repository, use a new absolute destination:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @braskit/e2e exec install-electron
pnpm --filter @braskit/web build
pnpm --filter @braskit/desktop build
$stage = Join-Path $env:TEMP 'Braskit Desktop'
pnpm --filter @braskit/desktop stage:windows "$stage"
& (Join-Path $stage 'Braskit.exe')
```

Keep `Braskit.exe` with the rest of the staged directory. The app loads its interface locally and uses the bundled Node.js runtime and server. Neither an installed Node.js nor `BRASKIT_NODE` nor a separate development server is required. Staging downloads the official Windows x64 Node.js zip and checks its pinned SHA-256 before extraction. It uses Electron and other dependencies from the frozen lockfile.

The resulting app can open a local Git project and display the Agent panel. Worktree review remains unavailable on Windows. The CI smoke runs the unpacked layout with a fresh data directory and no Node.js or project source from the build workspace. It does not test an installer, app signing or installation permissions.
