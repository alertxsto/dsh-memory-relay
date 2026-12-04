# DSH Memory Relay 1.0.3 — details

DSH Memory Relay adds a bounded, owner-controlled memory to DSH: persistent profile and agent notes that are injected into new live sessions, an approval queue for proposed changes, optional self-improvement review, and optional skill proposals. The Settings surface lives under **Settings → Memory**.

## Install and uninstall

Install the package through the DSH plugin manager (or add it as a local package to a profile) and enable the **DSH Memory Relay** bundle. Do not edit the active profile's `cordis.patch.yml` by hand; the plugin manager and the settings document are the supported surfaces.

After installing:

1. Open **Settings → Memory**.
2. Review the resolved storage root in the section header.
3. Set limits and the write gate; review is off until you explicitly opt in.

**Prerequisites.** The plugin needs a POSIX host (it uses `getuid` and `O_NOFOLLOW`) and a private storage directory: a `memories` directory owned by you with mode `0700`, containing regular single-link files at `0600`. It never creates or adopts a directory that already has looser ownership or permissions, and it refuses symlinks. If those checks fail the Host logs one warning and registers **nothing** — no memory tool, no prompt section, no owner routes and no Settings section — so open the Host log, fix the directory, and reload the plugin; **Retry** cannot recover this state. The write gate is **off by default**: with it off, an agent's ordinary add writes commit immediately. Enable `writeApproval` before relying on approval.

Uninstall through the plugin manager. Uninstalling removes the tool, prompt section, owner routes, Settings section, and toast. It does **not** delete anything under the resolved storage root or the skills root: your memory files (`USER.md`, `MEMORY.md`), staged records under `pending/`, the rotated review log `review.jsonl` (it holds session IDs, provider/model names, durations and counts), and the toast high-water mark `notify.json` all remain, as do committed skills. Remove those separately if you want a clean reset.

The package ships:

- `lib/index.js` — Host plugin.
- `lib/client.js` — generated browser ModuleLoader artifact (do not edit; rebuild with the command in the README).
- `locale/en.json`, `locale/zh.json` — identical key sets (301/301); `meta` drives the Plugin Manager row and points at this document.
- `icon.svg` — the plugin glyph.

## Settings surface

- **Profile** edits the user store (`USER.md`) and the profile character limit. It also shows read-only activation facts.
- **Agent memory** edits the agent store (`MEMORY.md`), the agent character limit, the write gate, the security scan switch, and the pending queue cap. The editor is bound to the raw canonical text, including `§` entry separators; the live counter matches the Host's character count. Save is an explicit, revision-fenced commit.
- **Pending** lists staged changes with an expandable exact diff. Approve applies the change; Reject asks for confirmation and discards it. A conflict is shown inline and the row stays available.
- **Review** is the explicit opt-in, route, cache mode, consent, notification, limits, manual-run, and recent-outcome surface. The cache choice is **Safe** (default) or **Warm**; Warm is disabled until the route is the session route. The recent-outcome list and the pool of eligible turns live in the Host process: they reset on a plugin reload or DSH restart, and the rotated `review.jsonl` on disk is not surfaced here.

Every save is fenced with the revision the UI loaded. A changed file produces a conflict instead of a silent rebase; reload and review the current text. The activation flags (`enabled`, `memoryEnabled`, `userEnabled`, `storageDir`) are read-only in the editor and require a plugin reload to change.

## Snapshot lifecycle

Memory is rendered on the **first prompt assembly of each live session runtime** and stays frozen for that runtime. Saving entries therefore changes the files immediately but does not rewrite the current live Agent's prompt; the new text appears in new sessions or after that runtime is reopened/reloaded. The section states this explicitly.

Reopening a persisted session or restarting DSH builds a new snapshot. The review pipeline and the editors always read the live files, never the frozen prompt copy.

If a stored file does not satisfy the **current** policy — a lowered character limit, a scanner match after an out-of-band edit, or a permission check — the whole store is withheld from injection: its block becomes `[unavailable] (stored notes unavailable)` with one Host warning, and no entries from that store reach the model until you repair it. Lowering a limit below the current size of a file therefore removes that store from new sessions' prompts, even though the file itself is untouched.

**Prompt-injection boundary.** Whatever ends up in these files is rendered into a system-prompt section of every later session. The text can come from an agent's own `add` writes and from review-authored batches distilled from conversation content; the only automatic filter is the heuristic scanner described below, and the rendered section carries a short warning that memory is data, not instructions. Enable `writeApproval` on hosts where agents read untrusted web or repository content.

## Write approval and pending limits

- `writeApproval` stages every foreground write, including a foreground correction (patch/remove). With the gate off, foreground batches apply directly; review-driven corrections and removals always stage for owner approval regardless of the gate.
- `maxPending` (1–200) caps the staging queue. Approvals and rejections are revision-fenced: a stale `before` revision is a conflict, never a rebase. Rejecting an already-applied record dismisses it without replaying the change.
- `securityScan` runs the heuristic memory pattern scanner on writes. Structural checks, skill scanning, and review privacy filtering remain on even when the scanner is disabled; the scanner is a guardrail, not a sandbox.
- Character limits are hard caps. Overflow is refused with the documented error; the editor disables Save when the draft is over the current limit.

Approval matrix, exactly as implemented:

| Source | With `writeApproval` off (default) | With `writeApproval` on |
|---|---|---|
| Foreground tool, add-only | Commits immediately | Stages |
| Foreground tool, patch/remove | Commits immediately | Stages |
| Review, add-only | Commits immediately | Stages |
| Review, any patch/remove | Stages | Stages |
| Any skill proposal | Stages | Stages |

## Review opt-in and routing

Review is **off by default** (version 1.0.3). Enable it in **Settings → Memory → Review**, choose a route, choose a cache mode, and accept the consent version that belongs to that mode. Consent saved for the old digest review, or for the other cache mode, does not enable the current mode.

- **Session** uses the parent session's selected provider and model. **Fixed** uses the provider and model you enter. Each job pins its route and cache mode at admission; a route change cancels queued or active jobs on that route, and a cache-mode change cancels jobs admitted on the previous mode. There is no fallback.
- **Manual** waits for **Run review now**. **Automatic** reviews after 10 completed human turns for memory and, when skills are enabled, 10 tool calls for skills. Both thresholds are configurable; zero disables that trigger. When both are due, one child handles both. Short turns count toward cadence.
- Excluded sessions, child sessions, and in-progress turns are not seeded. Opt-out and exclusion cancel affected jobs; starting a new parent turn does not cancel a review already running from a completed prefix.
- **Safe** (default) keeps the curated, redacted seed, review-scoped skill tools, and a cold cache. **Warm** is opt-in and only valid on the session route; it uses the literal `buildForkSeed` prefix, the parent system prompt and full `tools[]`, and the parent provider/model/reasoning/`maxTokens`, so the provider can reuse the parent's cached prefix.
- Consent is versioned: `full-transcript-v1` for safe and `full-transcript-warm-v1` for warm. Warm consent covers the literal transcript, attachments, system/developer text, and any secret that passes the scanner. Switching to warm, or switching cache mode while review is enabled, requires fresh consent; a warm → safe downgrade with review off stores the matching safe version instead of leaving a mismatched one.
- Warm child dispatch is narrowed by a guard to `memory`, `skill_manage`, and the read-only `skill` loader; every other inherited tool stays visible in the schema but is refused. When skill proposals are disabled, `skill_manage` reads stay permitted but create/update are refused with the same rule the warm prompt states. The safe child keeps the scoped `memory`/`skill_*` tools. The global `skill_manage` tool is registered only while review is enabled and stages every create/update for owner approval.
- Review corrections and skill writes are always proposals; memory additions apply only with the write gate off. A single review may stage at most two skill proposals in either cache mode. Pending identifies the parent session. A failed review write (scanner block, conflict, disabled target, proposal limit) is recorded with a stable error code, so a run with work and a failure settles `partial` rather than `ok`/`error:null` in both cache modes.
- The panel shows eligible sessions, the cache choice and consent copy, read-only progress, and recent results. Recent warm rows show the cache read count or a miss label; safe rows do not. Reload clears in-process progress and counters; jobs are not resumed.

### Warm cache limits

- Warm is for a live root session with a completed turn; it is not eligible on a fixed route and does not fall back to safe when a parent prefix no longer matches.
- A parent session created before the plugin (and its global `skill_manage` tool) loaded has a different tool surface; warm reviews for that session miss the cache. Start a new session after enabling review for a clean warm run.
- A provider that does not report cache usage on the first child request produces `cacheReadTokens: 0`; that sampled record then has `cacheMiss: true` and keeps its normal `ok`/`partial`/`failed` result. A warm run that never issued its first request (no route, oversized seed, creation failure, cancellation) records `cacheReadTokens: 0` with `cacheMiss: false`, because there is no provider evidence either way. There is no retry and no second review call.
- Warm cache reuse is scoped to the same provider/model prefix; it is not a cross-provider or cross-session guarantee.

## What leaves the Host

When a review runs, its provider receives the curated conversation prefix through the last completed turn, including tool calls and their results. The request includes the review instructions, current memory and usage, and a skill catalog when enabled. The child can read an existing `SKILL.md` before proposing an update, but cannot read support files.

**Safe** sends the curated prefix only: inherited system/developer text is removed, attachments and non-text content are replaced, and recognizable secrets in conversation text, tool arguments, and tool-result metadata are redacted. This is pattern-based best effort, not a guarantee.

**Warm** sends the literal `buildForkSeed` prefix through the last completed turn, including tool calls and their results, attachments, system/developer text, and any secret that passes the scanner. It also inherits the parent's tool schemas (the guard only blocks dispatch). The review prompt with current memory usage and the skill catalog is appended after that prefix. Keep sensitive sessions excluded; enabling review does not exempt its writes from normal store and approval controls.

**Retention:** DSH saves the curated prefix again as a review session linked to its parent. DSH 0.2.2-rc.5 provides no API for this plugin to delete that saved session; opt-out, uninstall, or cancellation does not remove it. The provider may retain data under its own terms. Cancellation cannot withdraw data already sent.

The seed cap defaults to 256 KiB; an oversized prefix is skipped without falling back to a digest. A child defaults to 8 tool calls, 12 steps, and a 3-minute deadline. The rotated `review.jsonl` contains structured outcomes and counts, including `cacheReadTokens` and `cacheMiss`, not conversation or model prose.

**Cache proof.** The fake-adapter acceptance fixture captures the parent's last request and the child's first request and compares the system text, the full serialized tool schemas, and the message prefix. An exact prefix records `cacheReadTokens > 0` and `cacheMiss: false`; a drifted prefix records a miss without retrying. The automated fake-adapter proof is green. The procedure for observing real provider cache tokens on a scratch profile is documented in `docs/DELIVERY.md`, and that observed result is still pending the owner's run; no provider run was performed in this tree, and the live `web` profile is never used.

## Profile isolation and shared skills

- Memory storage is **per profile** and resolved from the profile root (or an absolute `storageDir` override). Two profiles in the same DSH home do not share memory files. The resolved root is shown in the section; errors never expose other paths.
- Approved skills are written under the **DSH home's skills root**, not a profile. Skills are therefore shared with other profiles that use the same home, and may become visible in their catalogs. The review consent copy states this; the Pending diff shows the exact files before approval.
- A `create` proposal is refused when the name already exists. An approved `update` replaces that skill's `SKILL.md` (support files are untouched), including a skill this plugin did not author, so an existing shared skill can be rewritten after owner approval. Put `metadata.dsh.locked: true` in a skill's frontmatter to make the plugin refuse create/update proposals for it.
- The plugin creates the skills root as a private `0700` directory and refuses an existing root that is not a real, user-owned `0700` directory or that contains symlinked components. When it refuses, skill proposals stay unavailable even though the toggle reads as enabled; fix ownership/mode (or remove the directory and let the plugin recreate it) and reload.
- Scratch/testing profiles must use a disposable home. Never point the plugin at the active home for acceptance runs.

## Owner-only routes and unavailable states

The browser uses owner-only, same-origin JSON routes under `/api/dsh-memory/` (`state`, `pending-detail`, `write`, `pending`, `review`, `last`). Requests use credentials and `no-store`, are bounded by a request timeout, and map failures to stable categories; raw error bodies are never rendered.

The section shows **unavailable** when the Host has not exposed the owner routes, when the `dsh-memory` ConfigForm namespace is absent, or when the settings document is read-only. It never binds to a lookalike namespace or falls back to a weaker route. Use **Retry** after fixing the plugin configuration; changing activation flags needs a plugin reload.

## Implementation status and known gaps

Host checks use DSH 0.2.2-rc.5 in disposable homes and loopback servers. The plugin has not been installed on an active profile.

- **Interrupted approvals:** a proposal whose publication may have started cannot be applied again. An exact match with the recorded result may be dismissed as already applied. Older records without a durable approval marker are inspectable and dismissible, but must be proposed again before approval. Rejecting an unreadable private record moves it out of the queue without deleting it; unsafe filesystem entries require owner inspection.
- **Provider rate limits** pause dispatch for the affected route for up to ten minutes, defaulting to 30 seconds without a usable retry hint. The failed job is not replayed.
- **Reasoning effort** is sent only if the selected model advertises the configured value. Otherwise, review omits the override and logs a warning.
- **Skill shadowing:** review skips proposals for names shadowed in the originating Agent's catalog. The Host checks again before staging and approval.
- **Review history** (`recent` outcomes and eligible turns) is per Host process and resets on a plugin reload or DSH restart; the rotated `review.jsonl` is written but no owner route serves it.
- **Restart, uninstall, and isolation:** the disposable Host gate verifies persisted memory, pending proposals and logs after restart, isolated memory contents for two profiles in one home, and removal of the tool and owner routes without deleting memory or a user skill. It does not verify uninstall in the browser.
- **Session search** (episodic recall over past sessions) is **not** part of this plugin. Enable the official `@deepseek-ai/dsh-experimental-session-search` plugin from Settings → Plugins; the injected guidance already points the agent at it when available. This plugin does not enable it silently.
- **Installation on the active profile** has not been performed. The bundle exists only in the build workspace and disposable test Homes.

## Session search (episodic memory)

Memory is the always-present, curated layer; it does not search old conversations. For details that are not in memory, install the official Session search plugin (`@deepseek-ai/dsh-experimental-session-search`) from Settings → Plugins. It is optional and off by default, searches earlier sessions in the same working directory, and is not bundled with this plugin.

## Cross-process writer limits

Writes are serialized **only among cooperating plugin operations in one process** using per-target locks, exact revision checks, and atomic temp-file/rename publication. Another process (an editor, another DSH instance, or a concurrent external writer) can change the files between operations; DSH Memory Relay detects the changed revision and reports a conflict instead of overwriting or replaying it. There is no cross-process lock or watcher. If a rename succeeds but the following directory sync fails, storage reports an ambiguous durability failure; reconcile from the exact bytes instead of automatically retrying the write.

Back up memory files with your normal profile backup. Uninstalling, resetting, or editing files out of band is outside the plugin's safety guarantees.