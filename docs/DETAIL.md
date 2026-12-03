# DSH Memory Relay — details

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
- `locale/en.json`, `locale/zh.json` — identical key sets; `meta` drives the Plugin Manager row and points at this document.
- `icon.svg` — the plugin glyph.

## Settings surface

- **Profile** edits the user store (`USER.md`) and the profile character limit. It also shows read-only activation facts.
- **Agent memory** edits the agent store (`MEMORY.md`), the agent character limit, the write gate, the security scan switch, and the pending queue cap. The editor is bound to the raw canonical text, including `§` entry separators; the live counter matches the Host's character count. Save is an explicit, revision-fenced commit.
- **Pending** lists staged changes with an expandable exact diff. Approve applies the change; Reject asks for confirmation and discards it. A conflict is shown inline and the row stays available.
- **Review** is the explicit opt-in, route, consent, notification, limits, manual-run, and recent-outcome surface. The recent-outcome list and the pool of eligible turns live in the Host process: they reset on a plugin reload or DSH restart, and the rotated `review.jsonl` on disk is not surfaced here.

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

Review is **off by default** and makes no model call until you enable it and save an explicit provider/model route.

- **Manual** mode collects eligible completed turns and waits for **Run review now**; **Automatic** also queues them as they close. The cooldown and queue bounds are enforced by the Host.
- The route is explicit; there is no fallback to the foreground model. Changing the provider, model, or consent requires saving the new route as one atomic revision-fenced mutation, and the UI asks for fresh consent before enabling or changing the route.
- Excluded sessions are omitted from collection and from **Run review now**. Excluding a session cancels its queued and active reviews without affecting other sessions. Only root, eligible, completed turns with human input are considered.
- A turn whose eligible text is shorter than `reviewMinChars` (default 120 code points) produces no review at all, so short exchanges never reach the model and the section keeps reporting no eligible turn.
- Skill proposals are **off by default** (`reviewSkillsEnabled`). When enabled they are always staged for owner approval; the review never writes or edits a skill directly.
- A review in progress can outlive the panel. The Run button stays disabled while the Host reports an active review or no eligible turn.
- Opting out or changing the provider/model cancels affected queued reviews and signals active requests to abort. Cancellation blocks later model calls and writes from those jobs; it cannot withdraw data the provider already received.

## What leaves the Host

When review runs, the following bounded, privacy-filtered material is sent to the configured provider/model:

1. A digest of the latest eligible completed turn (user and assistant text only, bounded by `reviewMaxTranscriptChars`, with oldest context dropped first).
2. Entries from enabled memory stores that pass privacy filtering, plus each such store's enabled flag and usage counters (characters, limit, percent). Revision hashes and record metadata stay local; a store whose entries privacy filtering would alter is omitted entirely.
3. Sanitized eligible skill names and descriptions when skills are permitted. To author an update, the configured model may also receive the existing `SKILL.md` before owner approval. If that file exceeds the byte limit or would need redaction, the update is skipped. Existing support files are not sent.

The following are omitted: attachments, tool calls/results, reasoning text, system/developer text, disabled stores, and content that privacy filtering would alter. Redaction is heuristic; it reduces obvious secrets but cannot guarantee that every sensitive string is removed.

**Provider retention:** the selected provider processes the request under its own terms and may retain it. This plugin cannot delete or withdraw data a provider has already received. The section shows the destination and repeats this before enabling.

Costs: each review consumes at least one model call, plus up to one parse retry and up to two authoring calls. Limits are bounded by configuration; failures are contained, logged with stable categories, and never written into the conversation transcript.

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