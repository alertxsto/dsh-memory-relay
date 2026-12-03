# Delivery report — DSH Memory Relay

**Release gate: hold, pending one UI check.** Host and browser acceptance passed in disposable homes; 124/124 unit and integration tests pass. Toast content in verbose mode was not inspected. The active `web` profile was not installed, restarted, or reconfigured. Nothing was committed, published, or installed outside disposable homes.

## Current evidence

| Check | Result |
|---|---|
| `npm run build`, `npm run check` | Pass. `lib/client.js` SHA-256 `eaaee49905061c40150c4827f38b4f165d775c32e3d5efe0294b78c815212dbe`. |
| `npm test` | 124/124 pass. Adds regressions for opt-out detail state, approval replay after cleanup failure, tampered approval markers, corrupt queue entries, route-change cancellation, stale-GET reuse, and draft rebase. |
| `check-m2.mjs` | Native tool and prompt, persisted same-ID reopen, exact output, matching, capacity, blocked-content omission. |
| `check-m3.mjs` | Real carrier: guest and anonymous refused; owner staging, diffs, approve/reject, fences, queue cap, streamed 413. |
| `check-m56.mjs` | Review applies add-only from a bounded payload; correction and skill create/update staged and approved; reject leaves no tree. |
| `check-automatic-review.mjs`, `check-skill-shadowing.mjs` | Automatic cooldown past five turns; shadowed and reserved names never reach authoring. |
| `check-lifecycle.mjs` | Persisted memory, pending and log survived restart with a held review and one queued job; neither replayed and no late write appeared. Two profiles in one home kept separate memory. Uninstall removed the tool and owner routes while preserving memory, log and a user skill. |
| Real browser (headless WebKit, disposable home) | Settings → Memory mounted; all four tabs opened. Opt-in saved only after the consent checkbox. Pending showed the staged correction, its diff, and approval applied the exact bytes. Live opt-out via the real ConfigForm aborted a held review. A second tab's overlapping edit blocked Save and Discard reloaded the current value. A save held open by a delayed response did not drop later typing. After uninstall the Settings entry and owner route were gone. |

Host gates ran serially after the last host change. The browser pass ran after the last client build. The earlier published hashes and counts in this file were stale.

## Unverified

- Verbose toast text and auto-dismiss were not inspected in the browser.
- Rate-limit backoff and reasoning-effort omission have focused unit tests only; the Host adapter gate did not exercise them.
- The fixture adapter is synthetic; no real provider consent, retention, or cost was exercised.

## Operational notes

- A proposal marked as started can never be approved again; an exact match with the recorded result is shown as already applied. Records written before this change carry no approval marker, so they must be proposed again before approval.
- Rejecting an unreadable private record moves it to `<id>.json.corrupt-<hex>` instead of deleting it; unsafe filesystem entries still require owner inspection.
- Approval state advances by replacing the record file with `renameSync`. Replacing an existing file this way is atomic on POSIX and is not verified on Windows.
- Cancellation blocks later model calls and writes from a cancelled job; data a provider already received cannot be withdrawn.
