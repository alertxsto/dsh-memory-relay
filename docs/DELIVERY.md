# Delivery report — DSH Memory Relay 1.0.3

**Release gate: working tree ready for owner review, not committed.** Version `1.0.3` is a tidy-up patch for the deferred Minor findings from the 1.0.2 whole-branch review. No new features: `safe` remains the default and the warm-cache premise is unchanged. Everything below ran in disposable `DSH_HOME` scratch directories on loopback; the live `web` profile was never read, copied, restarted, or changed.

## 1.0.3 tidy changes

- Warm `cacheMiss` now requires a sampled first `assistant/message` request. NO_ROUTE, SEED_TOO_LARGE, CREATE_FAILED, CANCELLED, and ROUTE_CHANGED settle with `cacheReadTokens: 0`, `cacheMiss: false`, no cache badge, and no `CACHE_MISS` log.
- Warm prompt and guard agree when skill proposals are disabled: reads stay permitted, and create/update are refused with the prompt's exact read-only rule.
- Failed warm writes through the inherited global `memory`/`skill_manage` tools feed the review tally, so the record is `partial`/`failed` with a stable code instead of `ok`/`error:null`.
- `adoptSnapshot` refuses to overwrite a frozen child, and warm setup logs one `SNAPSHOT_UNAVAILABLE` line when the parent has no frozen block.
- The client admission mirror matches the Host: warm + fixed is not enabled. A warm -> safe downgrade with review off persists the matching safe consent version, and the dead `REVIEW_CONSENT_VERSION` alias is removed.
- The cache mode is pinned at admission; a warm <-> safe change cancels queued and active jobs admitted on the previous mode.
- `CACHE_MISS` includes host-generated `job`, `session`, and `turn` identity only. `notify.js` bounds `cacheReadTokens` at 1,000,000 like the other counts.
- A `getConfig()` throw at the start of a run now settles a failed record instead of rejecting the drain microtask.
- `package.json` and `package-lock.json` are at `1.0.3`; `lib/client.js` was rebuilt.

## 1.0.2 warm-cache baseline (unchanged)

- `test/fixtures/m2/index.js` records the parent's last request (system text, full `tools[]`, messages, provider/model/`maxTokens`) and, for a warm child, compares its first request against that record. A matching prefix emits `usage` with `cacheReadTokens > 0`; a mismatch emits `cacheReadTokens: 0`. The comparison is the evidence, not a scripted hit.
- `test/fixtures/check-warm-cache.mjs` proves the prefix equality explicitly, `cacheReadTokens > 0`/`cacheMiss: false`, `result: 'memory+skill'`, two global `skill_manage` creates staged, memory staged under `writeApproval: true`, and a second scenario with a drifted parent prefix (`cacheMiss: true`, `status: 'ok'`, no retry). Its no-write evidence is scoped to what it asserts: `MEMORY.md` unchanged, pending kinds `memory` + two `skill`, and the three named skill directories absent.
- `test/fixtures/check-m8-ui.mjs` covers the cache setting, safe/warm consent copy, and warm disabled on the fixed route. It also corrected a stale `section` filter and now runs against the disposable browser.
- `cordis.patch.yml` now ships `reviewMode: automatic`; the patch had pinned `manual` while `lib/config.js`, the client defaults, and the plan's "never-enabled preselects session+automatic" contract said `automatic`. Without this the browser gate failed before reaching the cache assertions.
- At the 1.0.2 release, `package-lock.json` resolved to `1.0.2` (`npm install --package-lock-only --offline`); the 1.0.3 tree resolves to `1.0.3`.
- Docs updated: `README.md`, `docs/DETAIL.md`, this file, and a 1.0.2 warm-cache note appended to `docs/plans/2026-12-04-0201-feat-full-parity-review-plan.md`. Locale keys were already at parity from U1 (301/301); no locale edit was needed.

## Evidence

| Command | Observed result |
|---|---|
| `npm test` | `tests 172`, `pass 172`, `fail 0` |
| `npm run build` | `built lib/client.js (184919 bytes) from src/client/index.jsx` |
| `npm run check` | exited 0 (syntax and ModuleLoader envelope checks) |
| `node test/fixtures/check-automatic-review.mjs` | Passed: `Automatic review gates at ten turns or tools, preserves the other counter, and coalesces simultaneous triggers.` |
| `node test/fixtures/check-m56.mjs` | Passed: all five A9/A15/A17 checkpoints (native add, staged correction, staged skill create/approve/reject/update). |
| `node test/fixtures/check-lifecycle.mjs` | Passed: `A18`, `A12`, `A19 (Host)` restart/isolation/uninstall checks. |
| `node test/fixtures/check-review-fork.mjs` | Passed: `Review child received curated tool evidence, enforced scoped staging and scanning, and disposed after cancellation without writing.` |
| `node test/fixtures/check-warm-cache.mjs` | Passed: `Warm review reused the exact parent system/tools/message prefix, recorded a cache hit, staged memory+skill, and recorded the refused third proposal as partial; a drifted prefix recorded cacheMiss without a retry.` |
| Browser M8 (below) | Passed: `Review UI: recent rows show the warm cache read and no cache label on safe rows.` plus `Review UI: saved consent and route banners, cadence and budgets, read-only progress, opt-out, and no-change outcome.` |

Per-item RED/GREEN commands and expected-failure output for the 1.0.3 tidy are recorded in `.superpowers/sdd/2026-12-05-0520-feat-review-warm-cache-tidy-plan/task-1-report.md`.

Browser command used (machine-local, disposable home created by the launcher):

```sh
M0_BROWSER_MODULE=/home/alertxsto/.cache/site-qa/node_modules/playwright-core/index.mjs \
M0_BROWSER_EXE=/home/alertxsto/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome \
node test/fixtures/check-m8-ui.mjs
```

### Warm cache proof (fake adapter)

The fixture asserts, for the child's first warm request:

- `first.system` deep-equals the recorded parent system text.
- `first.toolSchemas` deep-equals the recorded parent `tools[]` (including `memory` and `skill_manage`).
- `first.messages.slice(0, parent.messages.length)` deep-equals the parent's last request messages.
- The suffix is exactly the replayed final parent assistant message, the review prompt, and the harness's own runtime reminder; the review prompt is the only new conversational message.
- `review.jsonl` records `cacheReadTokens > 0`, `cacheMiss: false`, `status: 'partial'` (the third proposal was refused), `result: 'memory+skill'`, `staged.memoryBatches: 1`, `staged.skillCreates: 2`, and `toolCalls: 4`.
- `MEMORY.md` is unchanged at that point, three pending rows (one `memory`, two `skill`) are attributed to the parent session with `source: 'review'`, and the three named skill directories are `ENOENT`.

The drift scenario tampers the recorded parent system prefix, runs a second warm review, and asserts `cacheReadTokens: 0`, `cacheMiss: true`, `status: 'ok'`, one child request (no retry), and an empty script queue.

### Real-provider acceptance (R10/DOD): deferred — open item

**This remains an open DoD item, not a completed one.**

Path taken: **deferred, not attempted.** This session cannot provision a scratch `DSH_HOME` that authenticates to DeepSeek without copying credentials out of the live profile, which the task forbids. The live `web` profile was not touched. The owner can run the following on their own machine, using their normal browser login in the scratch home and a parent session on a DeepSeek provider/model:

```sh
# 1. Build a local 1.0.3 tarball.
npm install && npm run build
mkdir -p .scratch/pack
npm_config_cache=.scratch/npm-cache npm pack --pack-destination .scratch/pack

# 2. Create a scratch home and install 1.0.3. Only a disposable home is used.
scratch=$(mktemp -d "$HOME/.local/share/dsh-memory-dod.XXXXXX")
DSH_HOME="$scratch" dsh --profile memory-dod --from-default-profile web --dump-config
DSH_HOME="$scratch" dsh plugin --profile memory-dod add "file:$PWD/.scratch/pack/alertxsto-dsh-memory-relay-1.0.3.tgz"

# 3. Start the scratch Web and authenticate in the printed loopback URL.
DSH_HOME="$scratch" dsh --profile memory-dod --host 127.0.0.1 --port 0 --no-open
```

In the scratch Web: open **Settings → Memory → Review**, enable review, keep the **session** route, choose **Warm**, accept `full-transcript-warm-v1`, save, then complete two eligible turns with a tool call and run **Run review now** for the second. After the review settles, inspect the record:

```sh
node -e 'const fs=require("fs"); const p=process.argv[1]; for (const line of fs.readFileSync(p,"utf8").trim().split("\n")) { const r=JSON.parse(line); console.log(r.jobId, "cacheReadTokens="+r.cacheReadTokens, "cacheMiss="+r.cacheMiss, "status="+r.status, "result="+r.result); }' \
  "$scratch/profiles/memory-dod/memories/review.jsonl"
rm -rf "$scratch"
```

Acceptance is `cacheReadTokens > 0` and `cacheMiss: false` on the warm record. A sampled zero is a documented miss, not a retry; a run that never issued its first request records `cacheMiss: false`. The owner should record the observed line in this file or the release ticket.

## Unverified / concerns

- Real DeepSeek cache tokens were not observed in this session; the real-provider DoD item remains open (deferred above) until the owner runs it.
- Provider retention of warm literal transcripts is a provider-side property; DSH cannot withdraw a review session it already persisted.
- Windows file replacement and toast detail remain unverified, as before.
- The warm fixture's suffix includes the harness runtime reminder after the review prompt; this does not break the parent prefix cache, but it is why the fixture asserts the suffix shape rather than a single-message difference.
- No commit, push, npm publish, host restart, or live-profile change was performed.

## 1.0.2 fix round 1 (U5 review)

Two findings were addressed in the same working tree; the deferred minors, `cordis.patch.yml` default, and the real-provider run were left alone.

- **Critical 1 — Recent reviews cache fields.** `src/client/api.js` was dropping `cacheReadTokens`/`cacheMiss` while normalizing `status().recent`, so the UI could never render them. The projection now preserves both (defaults `0`/`false` for older or safe records), `src/client/ReviewPanel.jsx` renders `review.cacheRead` ("Cache read {tokens} tokens") or `review.cacheMiss`, and both locales gained the keys. Safe rows stay unlabelled. `lib/client.js` was rebuilt (184001 bytes). `check-m8-ui.mjs` now saves a session-route warm review and asserts the hit label appears while no miss label is shown.
- **Important 2 — Warm prefix proof with tool evidence.** `check-warm-cache.mjs` now completes the parent turn with a real foreground `memory` tool call whose arguments contain the redactable `secret=abc123` token. The fixture asserts the warm seed contains that tool-call block and its tool result verbatim (`secret=abc123` survives, no `[redacted…`, no `[omitted non-text content]`) while the system/tools/messages prefix and `cacheReadTokens: 2048` hit still hold. The foreground proposal is rejected before review so the staging assertions stay unchanged; the drift/miss scenario is intact.

Evidence:

```text
$ node test/fixtures/check-warm-cache.mjs
Warm review reused the exact parent system/tools/message prefix, recorded a cache hit, and staged memory+skill; a drifted prefix recorded cacheMiss without a retry.

$ M0_BROWSER_MODULE=... M0_BROWSER_EXE=... node test/fixtures/check-m8-ui.mjs
Review UI: recent rows show the warm cache read and no cache label on safe rows.
Review UI: saved consent and route banners, cadence and budgets, read-only progress, opt-out, and no-change outcome.
...

$ npm test
ℹ tests 155
ℹ pass 155
ℹ fail 0

$ npm run build
built lib/client.js (184001 bytes) from src/client/index.jsx

$ npm run check
(exit 0)
```

The new projection test in `test/client-api.test.mjs` was written first and failed (cache fields were `undefined`), then passed after the `src/client/api.js` fix. Nothing was committed, published, or pointed at the live `web` profile.

## 1.0.2 final-review fix wave

- **Warm proposal cap:** the global `skill_manage` path now receives the claimed job's review tally through `createReviewSources.skillProposalCount`. A review child can stage at most two create/update proposals in either cache mode; the third returns `skill/proposal-limit` with the safe message. Normal-agent proposals remain uncapped. `check-warm-cache` exercises three scripted creates end to end: `toolCalls:4`, `staged.skillCreates:2`, pending memory + two skills, and the third tool result is the proposal-limit error.
- **Truthful gate docs:** `docs/DETAIL.md` now states the automated fake-adapter proof is green and the real-provider observed result is pending the owner's run; the 1.0.2 delivery used the then-current `tests 155` and `built lib/client.js (184001 bytes)` numbers and labels R10/DOD as an open item, not a completed one.

```text
$ node --test test/review-skill-tool.test.mjs
ℹ tests 12
ℹ pass 12
ℹ fail 0

$ node test/fixtures/check-warm-cache.mjs
Warm review reused the exact parent system/tools/message prefix, recorded a cache hit, and staged memory+skill; a drifted prefix recorded cacheMiss without a retry.

$ npm test
ℹ tests 155
ℹ pass 155
ℹ fail 0
```
