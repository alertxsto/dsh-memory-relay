# M2 acceptance: isolated installed Web Host

From the project root, with Node 24, installed `dsh 0.2.2-rc.5`, `npm`, `pnpm`, `tar` and the lockfile dependencies already installed locally (as for the unit suite), run:

~~~sh
npm test
node test/fixtures/check-m2.mjs
~~~

The second command is a separate, scratch-only E2E gate for [PLAN §§8, 18 (M2), 19.3 #1–7](<../../../PLAN.md>). It follows the [M0 profile/owner Fetch setup](<../../../docs/M0.md>) with a private `.scratch/m2.*` directory, fresh `memory-m2` profile, synthetic projects/stores, and a fresh, loopback-only Web process bound on port zero. Do not install the adapter into an existing profile or point the runner at an existing server. No browser is needed for this milestone.

The launcher composes the installed Web template and installs local tarballs via the real DSH plugin manager. Production source is packed as published; a scratch-only copy of the manifest includes the already installed, lockfile-pinned YAML dependency for offline installation. The runner does not run builds or download packages. All child processes use an allowlisted environment with empty home, cache and config roots; telemetry, title-model calls, and Memory review are off. A test-only Node preload restricts socket egress to loopback/scratch IPC. All model calls are local to the in-process fake adapter.

The fixture reads the Web launch credential from a private scratch log and uses it once to obtain the owner cookie. It does not print the URL, token, cookie, or raw log. The runner stops its disposable child and removes its private directory on success or failure (including SIGINT/SIGTERM); if forcibly killed, stop that exact scratch child before removing the verified scratch directory.

The adapter receives the real foreground request; it returns a native streamed `memory` call rather than invoking the tool body directly. The driver checks the exact prompt section and compiled schema, the canonical result from the runtime's `tools/result` event, the model-visible response and committed tool message, and exact disk contents. It checks the first request, the write turn's continuation, a later turn on the same Agent, a new Agent, and a persisted same-ID reopen through `ctx.agents.resume` after disposal. The reopen must retain prior human turns and load a new prompt snapshot. Live A4–A7 cases cover matching and native validation, exact capacity and consolidation, no-op duplicate identity, blocked and invisible content, malformed UTF-8, and ordinary multilingual technical text. Explicit duplicate repair through the owner editor requires M3; engine handling of pre-existing duplicates remains covered by the pure suite.
