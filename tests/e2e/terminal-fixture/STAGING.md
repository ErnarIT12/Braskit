# Private fixed-reporter package staging (Linux x64)

This builds an **uninstalled QA fixture**, not Braskit or a working Terminal. The production activation digest stays unset. The private CI build step checks/types the current fixture Main and the isolated test `staged-terminal.fixture.ts`, builds four Vite targets, verifies the two preloads, and checks the staged path map. No installed positive run is configured.

After reproducing that build in the same trusted checkout, explicitly supply both original, local release archives. Verify independently against [Node's signed SHASUMS](https://nodejs.org/en/blog/release/v26.13.0#shasums) and the [official Electron release assets](https://github.com/electron/electron/releases/expanded_assets/v45.6.1). Node v26.13.0 x64 `.tar.xz`: `d28a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997`; Electron v45.6.1 x64 ZIP: `c0970f342bf3d1483195437015f1bb0d319478f6c3d210d538ed21e4222f6a3c`. A setup-node cache, package-manager integrity, extracted directory or unverified archive is not a substitute. The staging step has no network or upload code.

```text
python3 -B tests/e2e/terminal-fixture/test-stage-fixture.py
python3 -B tests/e2e/terminal-fixture/stage-fixture.py --check-build
python3 -B tests/e2e/terminal-fixture/stage-fixture.py /private/inputs/node-v26.13.0-linux-x64.tar.xz /private/inputs/electron-v45.6.1-linux-x64.zip
```

The manual builder requires a separately prequalified Linux/x64 machine: immutable reviewed source and built inputs, trusted kernel/procfs, compiler, linker, headers and system libraries. The process must have nonzero, equal real/effective/saved/filesystem user IDs and separately matching group IDs, no other supplementary group, all five capability sets (including bounding) empty, and `NoNewPrivs=1`. These are verified at entry and before both compiler invocations. If qualification is absent, stop after the read-only checks. Do not use sudo or relax runner policy; extraction or staging on an arbitrary host is not qualification.

Only the last command writes a new private `/tmp/braskit-terminal-stage-*` directory. It compiles the fixed reporter and fixture-only helper via the system C compiler; it never runs them, Node or Electron. The final receipt commits to all output file bytes (not VM ownership, filesystem permissions, or proof of sandboxing). Keep the SHA independently with the source revision and build tool versions. The stage is never installed, executed or published by these commands.

A later, independently provisioned private runner is required. The separately reviewed installed verifier must compare the exact receipt under the root-owned, capability-free, immutable install; then the dedicated Playwright config must select **`staged-terminal.fixture.ts`** (not `.spec.ts`), one worker and no traces/screenshots/video. Use the current fixture Main, not a copy from an older pilot. Until the installed verifier and actual renderer/kernel checks pass under the ordinary non-elevated test user, positive packaged Terminal QA remains unverified. Do not add the installed suite to the ordinary CI run.
