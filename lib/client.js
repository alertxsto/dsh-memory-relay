window.__ModuleLoader__.load({
  id: "@alertxsto/dsh-memory-relay",
  factory(require) {
    var module = { exports: {} };
    var exports = module.exports;
    var __defProp = Object.defineProperty;
    var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
    var __getOwnPropNames = Object.getOwnPropertyNames;
    var __hasOwnProp = Object.prototype.hasOwnProperty;
    var __export = (target, all) => {
      for (var name in all)
        __defProp(target, name, { get: all[name], enumerable: true });
    };
    var __copyProps = (to, from, except, desc) => {
      if (from && typeof from === "object" || typeof from === "function") {
        for (let key of __getOwnPropNames(from))
          if (!__hasOwnProp.call(to, key) && key !== except)
            __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
      }
      return to;
    };
    var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
    
    // src/client/index.jsx
    var index_exports = {};
    __export(index_exports, {
      apply: () => apply,
      inject: () => inject
    });
    module.exports = __toCommonJS(index_exports);
    
    // src/client/api.js
    var BASE = "/api/dsh-memory";
    var TIMEOUT_MS = 1e4;
    var MAX_JSON_BYTES = 512 * 1024;
    var ApiError = class extends Error {
      /**
       * @param {string} category - stable category used by the UI.
       * @param {{status?: number, code?: string|null}} [details] - HTTP status and documented code.
       */
      constructor(category, details = {}) {
        super(category);
        this.name = "ApiError";
        this.category = category;
        this.status = details.status ?? 0;
        this.code = details.code ?? null;
      }
    };
    var CODE_CATEGORIES = Object.freeze({
      "memory/overflow": "overflow",
      "memory/blocked": "blocked",
      "memory/invalid-entry": "invalid-entry",
      "memory/conflict": "conflict",
      "skill/conflict": "conflict",
      "memory/io": "io",
      "memory/pending-not-found": "not-found",
      "memory/invalid-request": "invalid",
      "memory/invalid-config": "invalid",
      "skill/invalid": "invalid",
      "skill/blocked": "blocked",
      "skill/too-large": "too-large",
      "memory/too-large": "too-large",
      "memory/queue-full": "queue-full",
      "memory/review-disabled": "review-disabled",
      "memory/no-eligible-turn": "no-eligible-turn",
      "memory/already-applied": "already-applied",
      "memory/unavailable": "unavailable",
      "memory/disabled": "disabled"
    });
    var STATUS_CATEGORIES = Object.freeze({
      400: "invalid",
      401: "unauthorized",
      403: "disabled",
      404: "not-found",
      409: "conflict",
      413: "too-large",
      422: "overflow",
      429: "queue-full",
      500: "io",
      502: "io",
      503: "unavailable"
    });
    var ERROR_KEYS = Object.freeze({
      overflow: "error.overflow",
      blocked: "error.blocked",
      "invalid-entry": "error.invalidEntry",
      conflict: "error.conflict",
      io: "error.io",
      "not-found": "error.notFound",
      disabled: "error.disabled",
      unavailable: "error.unavailable",
      unauthorized: "error.unauthorized",
      invalid: "error.invalid",
      "invalid-response": "error.invalidResponse",
      "too-large": "error.tooLarge",
      "queue-full": "error.queueFull",
      network: "error.network",
      timeout: "error.timeout",
      "review-disabled": "error.reviewDisabled",
      "no-eligible-turn": "error.noEligibleTurn",
      "already-applied": "error.alreadyApplied",
      "form-refused": "error.formRefused",
      unknown: "error.unknown"
    });
    function safeCode(value) {
      return typeof value === "string" && Object.hasOwn(CODE_CATEGORIES, value) ? value : null;
    }
    function categoryForResponse(status, code) {
      if (code !== null) return CODE_CATEGORIES[code];
      return STATUS_CATEGORIES[status] ?? (status >= 500 ? "io" : "unknown");
    }
    function categoryFromStoreCode(code) {
      return typeof code === "string" && Object.hasOwn(CODE_CATEGORIES, code) ? CODE_CATEGORIES[code] : null;
    }
    function errorText(t, category) {
      if (category === "blocked") return t("error.blocked", { reason: t("error.reason.scan") });
      return t(ERROR_KEYS[category] ?? "error.unknown");
    }
    function isRecord(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }
    function finiteNonNegative(value) {
      return typeof value === "number" && Number.isFinite(value) && value >= 0;
    }
    function safeText(value) {
      return typeof value === "string" ? value : "";
    }
    var validCount = (value) => Number.isSafeInteger(value) && value >= 0;
    var reviewCode = (value) => typeof value === "string" && /^(?:[A-Z][A-Z0-9_]*|[a-z]+(?:-[a-z]+)+)$/.test(value) && value.length <= 64 ? value : null;
    var reviewJobId = (value) => typeof value === "string" && /^[\w-]{1,128}$/.test(value) ? value : null;
    var reviewRoute = (value) => value === "session" || value === "fixed" ? value : null;
    var reviewCounts = (value) => isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([, count]) => validCount(count))) : {};
    async function readJsonBody(response) {
      const type = response.headers.get("content-type") ?? "";
      if (!type.toLowerCase().includes("application/json")) return null;
      const declared = Number(response.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_JSON_BYTES) return null;
      try {
        return await response.json();
      } catch {
        return null;
      }
    }
    function createMemoryApi() {
      let snapshot = { status: "loading", state: null, error: null, refreshing: false };
      const listeners = /* @__PURE__ */ new Set();
      const controllers = /* @__PURE__ */ new Set();
      let refreshInFlight = null;
      let refreshEpoch = -1;
      let mutationEpoch = 0;
      let disposed = false;
      function publish(next) {
        if (disposed) return;
        snapshot = next;
        for (const listener of [...listeners]) {
          try {
            listener();
          } catch {
          }
        }
      }
      function subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }
      function getSnapshot() {
        return snapshot;
      }
      async function request(path, options = {}) {
        if (disposed) throw new ApiError("aborted");
        const { method = "GET", json, signal, timeoutMs = TIMEOUT_MS } = options;
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);
        const relayAbort = () => controller.abort();
        if (signal !== void 0) {
          if (signal.aborted) controller.abort();
          else signal.addEventListener("abort", relayAbort, { once: true });
        }
        controllers.add(controller);
        let response;
        try {
          response = await fetch(BASE + path, {
            method,
            credentials: "same-origin",
            cache: "no-store",
            redirect: "follow",
            headers: {
              accept: "application/json",
              ...json === void 0 ? {} : { "content-type": "application/json" }
            },
            body: json === void 0 ? void 0 : JSON.stringify(json),
            signal: controller.signal
          });
        } catch {
          if (signal?.aborted || disposed) throw new ApiError("aborted");
          if (timedOut) throw new ApiError("timeout");
          throw new ApiError("network");
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener?.("abort", relayAbort);
          controllers.delete(controller);
        }
        let data = null;
        try {
          data = await readJsonBody(response);
        } catch {
          data = null;
        }
        if (signal?.aborted || disposed) throw new ApiError("aborted");
        if (!response.ok) {
          const code = isRecord(data) && isRecord(data.error) ? safeCode(data.error.code) : null;
          throw new ApiError(categoryForResponse(response.status, code), { status: response.status, code });
        }
        if (data === null) throw new ApiError("invalid-response", { status: response.status });
        return data;
      }
      function normalizeStore(value, target) {
        if (!isRecord(value)) return null;
        const usage = isRecord(value.usage) && finiteNonNegative(value.usage.chars) && finiteNonNegative(value.usage.limit) ? {
          chars: value.usage.chars,
          limit: value.usage.limit,
          percent: finiteNonNegative(value.usage.percent) ? Math.floor(value.usage.percent) : 0
        } : null;
        const error = isRecord(value.error) && typeof value.error.code === "string" ? { code: value.error.code } : null;
        return {
          target,
          enabled: value.enabled === true,
          text: typeof value.text === "string" ? value.text : null,
          revision: typeof value.revision === "string" ? value.revision : null,
          usage,
          error
        };
      }
      function normalizePending(value) {
        if (!Array.isArray(value)) return [];
        return value.filter((item) => isRecord(item) && typeof item.id === "string" && typeof item.kind === "string" && typeof item.createdAt === "string").slice(0, 200).map((item) => ({
          id: item.id,
          kind: item.kind,
          createdAt: item.createdAt,
          source: safeText(item.source),
          target: safeText(item.target),
          name: safeText(item.name),
          summary: safeText(item.summary)
        }));
      }
      function normalizeReview(value) {
        const fallback = {
          enabled: false,
          available: false,
          availableReason: null,
          mode: null,
          model: null,
          route: null,
          eligible: [],
          recent: [],
          active: false,
          progress: null,
          debug: {}
        };
        if (!isRecord(value)) return fallback;
        const eligible = Array.isArray(value.eligible) ? value.eligible.filter((entry) => isRecord(entry) && typeof entry.sessionId === "string" && Number.isSafeInteger(entry.turn)).slice(0, 32).map((entry) => ({
          sessionId: entry.sessionId,
          turn: entry.turn,
          at: typeof entry.at === "string" ? entry.at : null
        })) : [];
        const recent = Array.isArray(value.recent) ? value.recent.filter(isRecord).slice(0, 10).map((entry) => ({
          ts: typeof entry.ts === "string" ? entry.ts : null,
          sessionId: typeof entry.sessionId === "string" ? entry.sessionId : null,
          turn: Number.isSafeInteger(entry.turn) ? entry.turn : null,
          status: typeof entry.status === "string" ? entry.status : null,
          result: ["none", "memory", "skill", "memory+skill"].includes(entry.result) ? entry.result : null,
          jobId: reviewJobId(entry.jobId),
          toolCalls: validCount(entry.toolCalls) ? entry.toolCalls : null,
          reason: reviewCode(entry.reason),
          route: reviewRoute(entry.route),
          model: isRecord(entry.model) ? {
            provider: safeText(entry.model.provider),
            model: safeText(entry.model.model)
          } : null,
          durationMs: finiteNonNegative(entry.durationMs) ? entry.durationMs : null,
          cacheReadTokens: Number.isSafeInteger(entry.cacheReadTokens) && entry.cacheReadTokens >= 0 ? entry.cacheReadTokens : 0,
          cacheMiss: entry.cacheMiss === true,
          applied: reviewCounts(entry.applied),
          staged: reviewCounts(entry.staged),
          error: reviewCode(entry.error)
        })) : [];
        let model = null;
        if (isRecord(value.model) && typeof value.model.provider === "string" && typeof value.model.model === "string") {
          model = { provider: value.model.provider, model: value.model.model };
        } else if (typeof value.model === "string") {
          model = { provider: safeText(value.provider), model: value.model };
        } else if (typeof value.provider === "string") {
          model = { provider: value.provider, model: "" };
        }
        const job = value.progress;
        const jobId = isRecord(job) ? reviewJobId(job.jobId) : null;
        const progress = jobId && typeof job.phase === "string" && /^[a-z][a-z-]{0,31}$/.test(job.phase) && validCount(job.toolCalls) && validCount(job.budget) ? {
          jobId,
          phase: job.phase,
          toolCalls: job.toolCalls,
          budget: job.budget,
          startedAt: typeof job.startedAt === "string" && Number.isFinite(Date.parse(job.startedAt)) ? job.startedAt : null
        } : null;
        const debug = {};
        if (isRecord(value.debug)) {
          for (const key of ["not-root", "excluded", "not-due", "queue-full", "no-human", "route-changed"]) {
            if (validCount(value.debug[key])) debug[key] = value.debug[key];
          }
        }
        return {
          enabled: value.enabled === true,
          available: value.available === true,
          availableReason: reviewCode(value.availableReason),
          route: reviewRoute(value.route),
          mode: value.mode === "manual" || value.mode === "automatic" ? value.mode : null,
          model,
          eligible,
          recent,
          active: value.active === true,
          progress,
          debug
        };
      }
      function normalizeState(value) {
        if (!isRecord(value)) return null;
        const stores = isRecord(value.stores) ? value.stores : {};
        return {
          available: value.available === true,
          root: typeof value.root === "string" ? value.root : null,
          identity: typeof value.identity === "string" ? value.identity : null,
          activation: {
            enabled: isRecord(value.activation) && value.activation.enabled === true,
            memoryEnabled: isRecord(value.activation) && value.activation.memoryEnabled === true,
            userEnabled: isRecord(value.activation) && value.activation.userEnabled === true,
            storageDir: isRecord(value.activation) ? safeText(value.activation.storageDir) : ""
          },
          stores: {
            user: normalizeStore(stores.user, "user"),
            memory: normalizeStore(stores.memory, "memory")
          },
          pending: normalizePending(value.pending),
          review: normalizeReview(value.review),
          notify: value.notify === "off" || value.notify === "on" || value.notify === "verbose" ? value.notify : "on"
        };
      }
      function refresh(options = {}) {
        if (disposed) return Promise.resolve();
        if (options.afterMutation) mutationEpoch += 1;
        if (refreshInFlight !== null && refreshEpoch === mutationEpoch) return refreshInFlight;
        const silent = options.silent === true;
        if (snapshot.state === null) publish({ ...snapshot, status: "loading", refreshing: true });
        else publish({ ...snapshot, refreshing: true, ...silent ? {} : { error: null } });
        const epoch = mutationEpoch;
        refreshEpoch = epoch;
        refreshInFlight = (async () => {
          try {
            const data = await request("/state");
            const state = normalizeState(data);
            if (state === null) throw new ApiError("invalid-response");
            if (epoch !== mutationEpoch) return;
            publish({ status: "ready", state, error: null, refreshing: false });
          } catch (error) {
            if (epoch !== mutationEpoch) return;
            const category = error instanceof ApiError ? error.category : "unknown";
            if (category === "aborted") {
              publish({ ...snapshot, refreshing: false });
              return;
            }
            publish({
              ...snapshot,
              status: snapshot.state === null ? "error" : "ready",
              error: category,
              refreshing: false
            });
          } finally {
            if (epoch === refreshEpoch) refreshInFlight = null;
          }
        })();
        return refreshInFlight;
      }
      async function write(target, text, expectedRevision) {
        const data = await request("/write", { method: "POST", json: { target, text, expectedRevision } });
        const store = isRecord(data) ? normalizeStore(data.store, target) : null;
        if (store === null) throw new ApiError("invalid-response");
        mutationEpoch += 1;
        const state = snapshot.state;
        publish({
          ...snapshot,
          status: "ready",
          error: null,
          state: state === null ? null : { ...state, stores: { ...state.stores, [target]: store } }
        });
        void refresh({ silent: true });
        return store;
      }
      async function pendingDetail(id, options = {}) {
        const data = await request("/pending-detail?id=" + encodeURIComponent(id), { signal: options.signal });
        if (!isRecord(data)) throw new ApiError("invalid-response");
        return data;
      }
      async function decide(action, id) {
        const data = await request("/pending", { method: "POST", json: { action, id } });
        await refresh({ silent: true, afterMutation: true });
        return data;
      }
      async function runReview(sessionId) {
        const data = await request("/review", { method: "POST", json: sessionId === void 0 ? {} : { sessionId } });
        await refresh({ silent: true, afterMutation: true });
        return data;
      }
      async function pollLast(since) {
        const query = since === null || since === void 0 ? "" : "?since=" + encodeURIComponent(String(since));
        const data = await request("/last" + query);
        if (!isRecord(data)) throw new ApiError("invalid-response");
        return {
          identity: typeof data.identity === "string" ? data.identity : null,
          mode: data.mode === "off" || data.mode === "on" || data.mode === "verbose" ? data.mode : "on",
          seq: Number.isSafeInteger(data.seq) && data.seq >= 0 ? data.seq : 0,
          event: data.event ?? null
        };
      }
      function dispose() {
        disposed = true;
        for (const controller of controllers) {
          try {
            controller.abort();
          } catch {
          }
        }
        controllers.clear();
        listeners.clear();
      }
      return { subscribe, getSnapshot, refresh, write, pendingDetail, decide, runReview, pollLast, dispose };
    }
    
    // locale/en.json
    var en_default = {
      meta: {
        title: "DSH Memory Relay",
        description: "Bounded persistent notes with owner-controlled memory and skill review.",
        detail: "docs/DETAIL.md"
      },
      nav: "Memory",
      title: "Memory",
      subtitle: "Persistent notes injected into every new session.",
      "state.loading": "Loading memory state…",
      "state.unavailable": "Memory is unavailable in this runtime.",
      "state.unavailableHint": "The Host did not expose the owner memory route. Check the plugin configuration and reload.",
      "state.retry": "Retry",
      "state.refreshFailed": "Could not refresh memory state: {reason}",
      "state.refreshing": "Refreshing…",
      "state.root": "Storage root",
      "state.available": "Available",
      "state.notAvailable": "Unavailable",
      "activation.title": "Runtime activation",
      "activation.root": "Resolved root",
      "activation.enabled": "Memory enabled",
      "activation.memoryEnabled": "Agent memory enabled",
      "activation.userEnabled": "Profile memory enabled",
      "activation.storageDir": "Storage directory",
      "activation.defaultRoot": "Default profile storage",
      "activation.restartRequired": "These values are read-only here. Changing them requires a plugin reload.",
      "activation.on": "On",
      "activation.off": "Off",
      "tablist.label": "Memory settings sections",
      "tab.profile": "Profile",
      "tab.memory": "Agent memory",
      "tab.pending": "Pending",
      "tab.review": "Review",
      "tab.pendingCount": "Pending, {n} awaiting approval",
      usage: "{used} / {limit} characters ({percent}%)",
      "usage.label": "Character usage",
      save: "Save",
      saving: "Saving…",
      reload: "Reload",
      saved: "Saved.",
      notSaved: "Not saved.",
      savedNextSession: "Saved entries appear on first prompt assembly for a new live session runtime. This live runtime keeps its snapshot.",
      "editor.label.user": "Profile notes",
      "editor.label.memory": "Agent notes",
      "editor.placeholder": "Write durable entries separated by a line containing §.",
      "editor.overLimit": "Over by {over} characters.",
      "editor.disabledStore": "This store is disabled. Enable it in the plugin configuration and reload.",
      "editor.unreadable": "This store cannot be read. Reload to retry.",
      "editor.reloadHint": "Reload discards unsaved edits.",
      "store.user.title": "Profile",
      "store.user.subtitle": "Preferences and facts about the owner. Loaded for new live sessions.",
      "store.memory.title": "Agent memory",
      "store.memory.subtitle": "Durable notes the agent keeps about this profile. Loaded for new live sessions.",
      "error.overflow": "Over the character limit. Remove or shorten entries.",
      "error.blocked": "Blocked by the security scan: {reason}",
      "error.invalidEntry": "An entry is not valid. Remove or rewrite it.",
      "error.conflict": "The file changed since it was loaded. Reload and try again.",
      "form.draftConflict": "These settings changed elsewhere while you were editing. Discard your draft to load the current values.",
      "form.discardDraft": "Discard draft",
      "error.io": "Could not access the memory files.",
      "error.notFound": "The pending change was not found.",
      "error.disabled": "Memory is disabled.",
      "error.unavailable": "Memory is unavailable.",
      "error.unauthorized": "This session is not authorized to change memory.",
      "error.invalid": "The request was rejected as invalid.",
      "error.invalidResponse": "The Host returned an unexpected response.",
      "error.tooLarge": "The request is too large.",
      "error.queueFull": "The pending queue is full. Resolve or dismiss an item first.",
      "error.network": "Could not reach the Host.",
      "error.timeout": "The Host did not respond in time.",
      "error.reviewDisabled": "Review is disabled or the configured route is unavailable.",
      "error.noEligibleTurn": "No eligible completed turn is waiting for review.",
      "error.alreadyApplied": "This proposal is already applied. Dismiss it without replaying.",
      "error.formRefused": "The Host refused this settings change. Reload and try again.",
      "error.unknown": "Something went wrong.",
      "error.reason.scan": "the saved text contains a blocked pattern",
      "common.cancel": "Cancel",
      "common.close": "Close",
      "common.retry": "Retry",
      "common.refresh": "Refresh",
      "common.dismiss": "Dismiss",
      "common.loading": "Loading…",
      "common.default": "Default",
      "pending.empty": "No pending writes.",
      "pending.approve": "Approve",
      "pending.reject": "Reject",
      "pending.dismiss": "Dismiss",
      "pending.kind.memory": "Memory",
      "pending.kind.skill": "Skill",
      "pending.kind.unknown": "Change",
      "pending.source.tool": "Agent",
      "pending.source.review": "Review",
      "pending.source.unknown": "Unknown source",
      "pending.target.user": "Profile",
      "pending.target.memory": "Agent memory",
      "pending.target.unknown": "Unknown target",
      "pending.summary.changed": "{n} entries changed",
      "pending.summary.proposed": "Memory change proposed",
      "pending.summary.skill": "Skill proposal",
      "pending.summary.corrupt": "Unreadable proposal. Reject to move the record out of the queue if it can be safely preserved.",
      "pending.relative.justNow": "Just now",
      "pending.relative.minutes": "{n} min ago",
      "pending.relative.hours": "{n} h ago",
      "pending.relative.days": "{n} d ago",
      "pending.relative.unknown": "Time unknown",
      "pending.createdAt": "Created {time}",
      "pending.expand": "Show diff",
      "pending.collapse": "Hide diff",
      "pending.detail.loading": "Loading diff…",
      "pending.detail.error": "Could not load this diff: {reason}",
      "pending.detail.state.pending": "Awaiting approval",
      "pending.detail.state.alreadyApplied": "Already applied",
      "pending.detail.state.conflict": "Changed since staged",
      "pending.detail.state.unavailable": "Cannot evaluate",
      "pending.detail.session": "Session {id}",
      "pending.detail.target": "Target: {target}",
      "pending.detail.source": "Source: {source}",
      "pending.detail.alreadyAppliedHint": "This change is already on disk. Dismiss it without replaying.",
      "pending.detail.conflictHint": "The store changed after this was staged. Reload and review the current file; the row is kept until you decide.",
      "pending.rejectConfirm": "Reject this change? It will not be applied.",
      "pending.rejectConfirmAction": "Reject change",
      "pending.busy": "Working…",
      "pending.actionFailed": "The change was not applied: {reason}",
      "pending.refresh": "Refresh pending",
      "pending.diff.before": "Before",
      "pending.diff.after": "After",
      "pending.diff.changed": "{added} additions, {removed} removals",
      "pending.diff.description": "Lines starting with + are additions and lines starting with - are removals.",
      "pending.diff.truncated": "The diff is truncated to keep the page responsive.",
      "pending.diff.empty": "No textual changes.",
      "pending.skill.newFile": "New file",
      "pending.skill.file": "File: {path}",
      "pending.skill.unchanged": "Unchanged",
      "pending.skill.contentUnavailable": "Content is not included in this summary.",
      "pending.detail.skillUpdate": "Replaces SKILL.md only. Support files are not shown unless changed.",
      "review.intro": "Review is off. Review sends nothing until you opt in and save.",
      "review.enabled": "Self-improvement review",
      "review.enabledHint": "Runs a separate review outside the conversation.",
      "review.optIn": "Enable review",
      "review.mode": "Mode",
      "review.mode.manual": "Manual",
      "review.mode.automatic": "Automatic",
      "review.mode.manualHint": "Eligible completed turns wait for Run review now.",
      "review.mode.automaticHint": "Reviews run in the background when either cadence threshold is reached.",
      "review.provider": "Provider",
      "review.providerPlaceholder": "Provider id",
      "review.model": "Model",
      "review.modelPlaceholder": "Select a provider and model before enabling review",
      "review.route": "Route source",
      "review.route.session": "The session’s current provider and model",
      "review.route.fixed": "A fixed provider and model",
      "review.cache": "Review cache",
      "review.cache.safe": "Safe",
      "review.cache.safeHint": "Curated seed and review-scoped tools; each review starts with a cold cache.",
      "review.cache.warm": "Warm",
      "review.cache.warmHint": "Literal transcript and the parent tool surface; the review reuses the parent cache prefix.",
      "review.cache.warmFixed": "Warm cache requires the session route; a fixed destination cannot reuse the parent prefix.",
      "review.destination": "Destination: {destination}",
      "review.routeEmpty": "No provider or model selected",
      "review.privacyConsent": "Review shares the data below with this destination: {destination}.",
      "review.privacy.title": "What can leave this Host",
      "review.privacy.transcript": "The full transcript through the latest eligible completed turn, after filtering, including tool calls and their results.",
      "review.privacy.memory": "Entries from enabled memory stores that pass privacy filtering, without revision hashes.",
      "review.privacy.catalog": "If skill proposals are enabled: capped, sanitized skill names and descriptions. An update may send the existing SKILL.md before approval, but not its support files.",
      "review.privacy.omitted": "System and developer text, attachments, and non-text content are omitted or replaced.",
      "review.privacy.warmTranscript": "The literal transcript through the latest eligible completed turn: messages, tool calls and their results, attachments, and system or developer text, with no filtering.",
      "review.privacy.warmSecrets": "Secret scanning still runs, but anything that passes it is sent literally and may be retained by the destination.",
      "review.privacy.warmPersisted": "Each review keeps a copy of this literal transcript in a saved review session linked to its parent. DSH cannot delete that session.",
      "review.privacy.retention": "The selected provider processes this data under its own terms and may retain it. This plugin cannot withdraw data a provider has already received.",
      "review.privacy.persisted": "Each review keeps a filtered copy of the transcript in a saved review session linked to its parent. DSH cannot delete that session.",
      "review.privacy.redaction": "Secret redaction matches known patterns and may miss sensitive information.",
      "review.privacy.remote": "Changing the route source, fixed destination, or cache mode requires new consent and cancels work admitted on the previous route.",
      "review.privacy.skills": "Approved skills are written under this DSH home and are shared with other profiles that use the same home. Skills always require owner approval.",
      "review.consent.checkbox": "I understand and consent to sending the data above to this destination: {destination}.",
      "review.consent.required": "Explicit consent is required before enabling review or changing its route.",
      "review.consent.warmCheckbox": "I understand and consent to sending the literal transcript, including tool calls and results, attachments, system and developer text, and any secret that passes scanning, to this destination: {destination}.",
      "review.consent.warmRequired": "Explicit consent to the literal warm transcript is required before saving the warm cache or changing its destination.",
      "review.skills": "Permit skill proposals",
      "review.skills.hint": "Off by default. Proposals are always staged for approval; no skill is written automatically.",
      "review.skills.proposalOnly": "Skills always require approval and may be visible to other profiles in this DSH home.",
      "review.notify": "Notifications",
      "review.notify.off": "Off",
      "review.notify.on": "On",
      "review.notify.verbose": "Verbose",
      "review.notify.hint": "Toasts show counts only. Verbose adds operation kinds and targets, never entry text.",
      "review.notify.offHint": "No toasts are shown; state and the pending badge still refresh.",
      "review.notify.onHint": "Shows how many changes were applied or are awaiting approval.",
      "review.notify.verboseHint": "Adds operation kinds and targets. No entry text, file content, or model summary.",
      "review.reasoningEffort": "Reasoning effort",
      "review.reasoningEffortPlaceholder": "Use the route default",
      "review.reasoningEffortHint": "Optional. Ignored when the selected model does not advertise it.",
      "review.excluded": "Excluded session IDs",
      "review.excludedPlaceholder": "One session ID per line",
      "review.excludedHint": "Up to 200 IDs. Excluded sessions are not reviewed, and saving an exclusion cancels their queued or running reviews.",
      "review.limits": "Review limits",
      "review.memoryNudgeTurns": "Completed turns per memory review",
      "review.skillNudgeTurns": "Tool calls per skill review",
      "review.cadenceHint": "Set a cadence to 0 to turn it off. Skill cadence only applies when skill proposals are enabled.",
      "review.maxToolCalls": "Review tool-call budget",
      "review.maxSteps": "Review step budget",
      "review.maxSeedBytes": "Maximum transcript size (bytes)",
      "review.maxOutputTokens": "Review output tokens",
      "review.timeoutMs": "Whole-review timeout (ms)",
      "review.cooldownTurns": "Automatic cooldown turns",
      "review.limitsHint": "Bounds are enforced by the Host. An invalid combination is refused, not clamped.",
      "review.save": "Save review settings",
      "review.saving": "Saving review settings…",
      "review.saved": "Review settings saved.",
      "review.refused": "The Host refused these review settings. Nothing was saved.",
      "review.invalid.route": "Select a provider and model before enabling review.",
      "review.invalid.ids": "Use at most 200 non-empty session IDs of 128 characters or fewer.",
      "review.invalid.number": "{field} must be an integer between {min} and {max}.",
      "review.run": "Run review now",
      "review.running": "Reviewing…",
      "review.manualBanner": "Manual review sends the filtered transcript, including tool calls and results, to this saved destination: {destination}. Nothing is sent until you run a review.",
      "review.progress": "Review {id} · {phase} · {calls}/{budget} tool calls",
      "review.phase.creating": "Preparing",
      "review.phase.running": "Running",
      "review.debug": "Skipped since plugin load: {counts}",
      "review.skip.not-root": "Not a root session",
      "review.skip.excluded": "Excluded",
      "review.skip.not-due": "Not due",
      "review.skip.queue-full": "Queue full",
      "review.skip.no-human": "No user input",
      "review.skip.route-changed": "Route changed",
      "review.last": "Last review",
      "review.recent": "Recent reviews",
      "review.none": "No reviews yet.",
      "review.requiresReload": "Requires a plugin reload",
      "review.available": "Route available",
      "review.unavailable": "Route unavailable",
      "review.eligible": "Eligible turns",
      "review.noEligible": "No eligible completed turn is waiting.",
      "review.selectSession": "Eligible turn",
      "review.session": "Session {id}, turn {turn}",
      "review.sessionAt": "Session {id}, turn {turn}, {time}",
      "review.queued": "Review queued.",
      "review.queueFailed": "Review was not queued: {reason}",
      "review.status.ok": "Completed",
      "review.status.partial": "Partially completed",
      "review.status.failed": "Failed",
      "review.status.skipped": "Skipped",
      "review.status.unknown": "Unknown",
      "review.applied": "{n} applied",
      "review.staged": "{n} staged",
      "review.duration": "{ms} ms",
      "review.toolCalls": "{n} tool calls",
      "review.result.none": "No changes",
      "review.result.memory": "Memory changes",
      "review.result.skill": "Skill changes",
      "review.result.memory+skill": "Memory and skill changes",
      "review.error.AUTH": "Authentication failed",
      "review.error.RATE_LIMIT": "Rate limited",
      "review.error.TIMEOUT": "Timed out",
      "review.error.NO_ADAPTER": "No adapter",
      "review.error.CANCELLED": "Cancelled",
      "review.error.INVALID_OUTPUT": "Invalid output",
      "review.error.UNAVAILABLE": "Unavailable",
      "review.error.NO_ROUTE": "No provider or model is available for this review",
      "review.error.NO_SEED": "No completed transcript is available for this review",
      "review.error.SEED_TOO_LARGE": "The transcript exceeds the configured size limit",
      "review.error.CREATE_FAILED": "Could not start the review agent",
      "review.error.SESSION_QUERY_UNAVAILABLE": "The session query service is unavailable",
      "review.error.AGENTS_UNAVAILABLE": "The agent service is unavailable",
      "review.error.ROUTE_CHANGED": "The route changed before the review could finish",
      "review.error.OTHER": "Review error ({code})",
      "review.recentHint": "Counts are Host-generated. Errors show a stable category only.",
      "review.cacheRead": "Cache read {tokens} tokens",
      "review.cacheMiss": "Cache miss",
      "review.runDisabled.reviewOff": "Review is off. Enable and save it first.",
      "review.runDisabled.routeMissing": "Select and save a provider and model first.",
      "review.runDisabled.unavailable": "The configured route is unavailable.",
      "review.runDisabled.noEligible": "No eligible completed turn is waiting.",
      "review.runDisabled.busy": "A review is already running.",
      "review.formUnavailable": "Settings are unavailable in this runtime.",
      "memorySettings.title": "Agent memory limits",
      "memorySettings.writeApproval": "Stage foreground writes",
      "memorySettings.writeApprovalHint": "Foreground writes become pending changes; corrections always stage.",
      "memorySettings.securityScan": "Security scan",
      "memorySettings.securityScanHint": "Scans stored text. Structural checks and skill scanning remain on.",
      "memorySettings.charLimit": "Agent memory character limit",
      "memorySettings.maxPending": "Pending queue cap",
      "memorySettings.maxPendingHint": "Maximum staged items kept for owner review.",
      "memorySettings.save": "Save agent memory settings",
      "profileSettings.title": "Profile limits",
      "profileSettings.charLimit": "Profile character limit",
      "profileSettings.save": "Save profile settings",
      "form.loading": "Loading settings…",
      "form.unavailable": "Configuration is unavailable for the dsh-memory namespace. Edits are disabled.",
      "form.readonly": "This deployment's settings document is read-only. Edits are disabled.",
      "form.noRevision": "The settings revision is not known yet. Edits are disabled until it loads.",
      "form.refused": "The Host refused this settings change. Reload and try again.",
      "form.saved": "Settings saved.",
      "toast.staged": "Changes proposed · {n} awaiting approval",
      "toast.applied": "Changes applied · {n}",
      "toast.verbose": "{applied} applied · {staged} awaiting approval",
      "toast.op.memoryAdded": "Notes added: {n}",
      "toast.op.memoryPatched": "Notes updated: {n}",
      "toast.op.memoryRemoved": "Notes removed: {n}",
      "toast.op.memoryBatches": "Memory batches: {n}",
      "toast.op.userAdded": "Profile notes added: {n}",
      "toast.op.userPatched": "Profile notes updated: {n}",
      "toast.op.userRemoved": "Profile notes removed: {n}",
      "toast.op.skillCreates": "Skill proposals: {n}",
      "toast.op.skillUpdates": "Skill updates: {n}",
      "form.invalidNumber": "{field} must be an integer between {min} and {max}."
    };
    
    // locale/zh.json
    var zh_default = {
      meta: {
        title: "DSH Memory Relay",
        description: "由所有者掌控的有界持久笔记，并支持记忆与技能审查。",
        detail: "docs/DETAIL.md"
      },
      nav: "记忆",
      title: "记忆",
      subtitle: "注入每个新会话的持久笔记。",
      "state.loading": "正在加载记忆状态…",
      "state.unavailable": "此运行时中记忆不可用。",
      "state.unavailableHint": "宿主未提供所有者记忆路由。请检查插件配置并重新加载。",
      "state.retry": "重试",
      "state.refreshFailed": "无法刷新记忆状态：{reason}",
      "state.refreshing": "正在刷新…",
      "state.root": "存储根目录",
      "state.available": "可用",
      "state.notAvailable": "不可用",
      "activation.title": "运行时启用状态",
      "activation.root": "解析后的根目录",
      "activation.enabled": "记忆总开关",
      "activation.memoryEnabled": "代理记忆已启用",
      "activation.userEnabled": "个人资料记忆已启用",
      "activation.storageDir": "存储目录",
      "activation.defaultRoot": "默认个人资料存储",
      "activation.restartRequired": "这些值在此处为只读。修改它们需要重新加载插件。",
      "activation.on": "开",
      "activation.off": "关",
      "tablist.label": "记忆设置分区",
      "tab.profile": "个人资料",
      "tab.memory": "代理记忆",
      "tab.pending": "待处理",
      "tab.review": "审查",
      "tab.pendingCount": "待处理，{n} 项等待批准",
      usage: "{used} / {limit} 个字符（{percent}%）",
      "usage.label": "字符使用量",
      save: "保存",
      saving: "正在保存…",
      reload: "重新加载",
      saved: "已保存。",
      notSaved: "未保存。",
      savedNextSession: "已保存的条目会在新的实时会话运行时首次组装提示词时出现。当前实时运行时保留其快照。",
      "editor.label.user": "个人资料笔记",
      "editor.label.memory": "代理笔记",
      "editor.placeholder": "在此写入持久条目，条目之间用仅含 § 的一行分隔。",
      "editor.overLimit": "超出 {over} 个字符。",
      "editor.disabledStore": "此存储已禁用。请在插件配置中启用并重新加载。",
      "editor.unreadable": "无法读取此存储。请重新加载后重试。",
      "editor.reloadHint": "重新加载会丢弃未保存的修改。",
      "store.user.title": "个人资料",
      "store.user.subtitle": "关于所有者的偏好与事实。供新的实时会话加载。",
      "store.memory.title": "代理记忆",
      "store.memory.subtitle": "代理针对此个人资料保留的持久笔记。供新的实时会话加载。",
      "error.overflow": "超出字符限制。请删除或缩短条目。",
      "error.blocked": "被安全扫描拦截：{reason}",
      "error.invalidEntry": "存在无效条目。请删除或重写。",
      "error.conflict": "文件在加载后已发生变化。请重新加载后重试。",
      "form.draftConflict": "编辑期间，这些设置已在其他位置更改。请放弃草稿以加载当前值。",
      "form.discardDraft": "放弃草稿",
      "error.io": "无法访问记忆文件。",
      "error.notFound": "未找到该待处理更改。",
      "error.disabled": "记忆已禁用。",
      "error.unavailable": "记忆不可用。",
      "error.unauthorized": "此会话无权更改记忆。",
      "error.invalid": "请求无效，已被拒绝。",
      "error.invalidResponse": "宿主返回了意外的响应。",
      "error.tooLarge": "请求过大。",
      "error.queueFull": "待处理队列已满。请先处理或驳回一项。",
      "error.network": "无法连接宿主。",
      "error.timeout": "宿主未及时响应。",
      "error.reviewDisabled": "审查已禁用，或配置的路由不可用。",
      "error.noEligibleTurn": "没有符合条件的已完成回合等待审查。",
      "error.alreadyApplied": "此提案已应用。请直接驳回，不要重放。",
      "error.formRefused": "宿主拒绝了此设置更改。请重新加载后重试。",
      "error.unknown": "发生了错误。",
      "error.reason.scan": "保存的文本包含被拦截的模式",
      "common.cancel": "取消",
      "common.close": "关闭",
      "common.retry": "重试",
      "common.refresh": "刷新",
      "common.dismiss": "忽略",
      "common.loading": "正在加载…",
      "common.default": "默认",
      "pending.empty": "没有待处理的写入。",
      "pending.approve": "批准",
      "pending.reject": "拒绝",
      "pending.dismiss": "驳回",
      "pending.kind.memory": "记忆",
      "pending.kind.skill": "技能",
      "pending.kind.unknown": "更改",
      "pending.source.tool": "代理",
      "pending.source.review": "审查",
      "pending.source.unknown": "来源未知",
      "pending.target.user": "个人资料",
      "pending.target.memory": "代理记忆",
      "pending.target.unknown": "目标未知",
      "pending.summary.changed": "更改了 {n} 个条目",
      "pending.summary.proposed": "提议更改记忆",
      "pending.summary.skill": "技能提案",
      "pending.summary.corrupt": "无法读取此提案。若记录可安全保留，拒绝会将其移出队列。",
      "pending.relative.justNow": "刚刚",
      "pending.relative.minutes": "{n} 分钟前",
      "pending.relative.hours": "{n} 小时前",
      "pending.relative.days": "{n} 天前",
      "pending.relative.unknown": "时间未知",
      "pending.createdAt": "创建于 {time}",
      "pending.expand": "显示差异",
      "pending.collapse": "隐藏差异",
      "pending.detail.loading": "正在加载差异…",
      "pending.detail.error": "无法加载此差异：{reason}",
      "pending.detail.state.pending": "等待批准",
      "pending.detail.state.alreadyApplied": "已应用",
      "pending.detail.state.conflict": "暂存后已变化",
      "pending.detail.state.unavailable": "无法评估",
      "pending.detail.session": "会话 {id}",
      "pending.detail.target": "目标：{target}",
      "pending.detail.source": "来源：{source}",
      "pending.detail.alreadyAppliedHint": "此更改已在磁盘上。请直接驳回，不要重放。",
      "pending.detail.conflictHint": "暂存后存储已变化。请重新加载并查看当前文件；在你决定前该行会保留。",
      "pending.rejectConfirm": "拒绝此更改？它不会被应用。",
      "pending.rejectConfirmAction": "拒绝更改",
      "pending.busy": "正在处理…",
      "pending.actionFailed": "更改未应用：{reason}",
      "pending.refresh": "刷新待处理",
      "pending.diff.before": "之前",
      "pending.diff.after": "之后",
      "pending.diff.changed": "{added} 处新增，{removed} 处删除",
      "pending.diff.description": "以 + 开头的行是新增，以 - 开头的行是删除。",
      "pending.diff.truncated": "为保持页面响应，差异已截断。",
      "pending.diff.empty": "没有文本更改。",
      "pending.skill.newFile": "新文件",
      "pending.skill.file": "文件：{path}",
      "pending.skill.unchanged": "未更改",
      "pending.skill.contentUnavailable": "此摘要未包含内容。",
      "pending.detail.skillUpdate": "仅替换 SKILL.md。除非有变化，否则不显示支持文件。",
      "review.intro": "审查已关闭。选择启用并保存之前，审查不会发送任何数据。",
      "review.enabled": "自我改进审查",
      "review.enabledHint": "在对话之外单独运行审查。",
      "review.optIn": "启用审查",
      "review.mode": "模式",
      "review.mode.manual": "手动",
      "review.mode.automatic": "自动",
      "review.mode.manualHint": "符合条件的已完成回合会等待“立即运行审查”。",
      "review.mode.automaticHint": "任一审查频率达到设定阈值时，审查会在后台运行。",
      "review.provider": "提供方",
      "review.providerPlaceholder": "提供方 ID",
      "review.model": "模型",
      "review.modelPlaceholder": "启用审查前请选择提供方和模型",
      "review.route": "路由来源",
      "review.route.session": "会话当前的提供方和模型",
      "review.route.fixed": "固定的提供方和模型",
      "review.cache": "审查缓存",
      "review.cache.safe": "安全",
      "review.cache.safeHint": "使用筛选后的种子和审查专用工具；每次审查都从冷缓存开始。",
      "review.cache.warm": "预热",
      "review.cache.warmHint": "使用原样会话记录和父级工具集；审查可复用父级缓存前缀。",
      "review.cache.warmFixed": "预热缓存需要使用会话路由；固定目标无法复用父级前缀。",
      "review.destination": "目标：{destination}",
      "review.routeEmpty": "未选择提供方或模型",
      "review.privacyConsent": "审查会将下列数据发送至：{destination}。",
      "review.privacy.title": "可能离开此宿主的内容",
      "review.privacy.transcript": "经过筛选的完整会话记录，截止到最近一个符合条件的已完成回合，包括工具调用及其结果。",
      "review.privacy.memory": "通过隐私过滤的已启用记忆存储条目，不含修订哈希。",
      "review.privacy.catalog": "若已启用技能提案，会发送经过限制和清理的技能名称与描述。更新提案可能在批准前发送现有的 SKILL.md，但不会发送其辅助文件。",
      "review.privacy.omitted": "系统和开发者文本、附件及非文本内容会被移除或替换。",
      "review.privacy.warmTranscript": "原样发送截止最近一个符合条件的已完成回合的完整会话记录：消息、工具调用及其结果、附件以及系统和开发者文本，不做筛选。",
      "review.privacy.warmSecrets": "敏感信息仍会扫描，但通过扫描的内容会原样发送，并可能被目标保留。",
      "review.privacy.warmPersisted": "每次审查都会在与父会话关联的审查会话中保存这份原样记录。DSH 无法删除该会话。",
      "review.privacy.retention": "所选提供方按其自身条款处理这些数据，并可能保留数据。本插件无法撤回提供方已经收到的数据。",
      "review.privacy.persisted": "每次审查都会在与父会话关联的审查会话中保存一份筛选后的记录。DSH 无法删除该会话。",
      "review.privacy.redaction": "敏感信息会按已知模式尽力遮盖，仍可能有遗漏。",
      "review.privacy.remote": "更改路由来源、固定目标或缓存模式需要重新同意，并会取消先前路由下接受的审查。",
      "review.privacy.skills": "经批准的技能会写入此 DSH 主目录，并与使用同一主目录的其他个人资料共享。技能始终需要所有者批准。",
      "review.consent.checkbox": "我理解并同意将上述数据发送至：{destination}。",
      "review.consent.required": "启用审查或更改其路由前，必须明确确认。",
      "review.consent.warmCheckbox": "我理解并同意将原样会话记录（包括工具调用及其结果、附件、系统和开发者文本，以及任何通过扫描的敏感信息）发送至：{destination}。",
      "review.consent.warmRequired": "保存预热缓存或更改其目标前，必须明确确认原样会话记录的同意。",
      "review.skills": "允许技能提案",
      "review.skills.hint": "默认关闭。提案始终暂存等待批准；不会自动写入任何技能。",
      "review.skills.proposalOnly": "技能始终需要批准，并且可能对此 DSH 主目录中的其他个人资料可见。",
      "review.notify": "通知",
      "review.notify.off": "关",
      "review.notify.on": "开",
      "review.notify.verbose": "详细",
      "review.notify.hint": "提示条仅显示计数。详细模式会补充操作类型和目标，不会显示条目文本。",
      "review.notify.offHint": "不显示提示条；状态和待处理徽标仍会刷新。",
      "review.notify.onHint": "显示已应用或等待批准的更改数量。",
      "review.notify.verboseHint": "补充操作类型和目标。不显示条目文本、文件内容或模型摘要。",
      "review.reasoningEffort": "推理强度",
      "review.reasoningEffortPlaceholder": "使用路由默认值",
      "review.reasoningEffortHint": "可选。若所选模型不支持，将会被忽略。",
      "review.excluded": "排除的会话 ID",
      "review.excludedPlaceholder": "每行一个会话 ID",
      "review.excludedHint": "最多 200 个 ID。已排除的会话不会被审查；保存排除项会取消对应会话中排队或运行中的审查。",
      "review.limits": "审查限制",
      "review.memoryNudgeTurns": "每次记忆审查所需的已完成回合数",
      "review.skillNudgeTurns": "每次技能审查所需的工具调用次数",
      "review.cadenceHint": "将频率设为 0 可关闭对应的定期审查。只有允许技能提案时才会定期审查技能。",
      "review.maxToolCalls": "审查工具调用次数上限",
      "review.maxSteps": "审查步骤数上限",
      "review.maxSeedBytes": "会话记录大小上限（字节）",
      "review.maxOutputTokens": "审查输出令牌数",
      "review.timeoutMs": "整次审查超时（毫秒）",
      "review.cooldownTurns": "自动冷却回合数",
      "review.limitsHint": "边界由宿主强制执行。无效组合会被拒绝，而不是截断。",
      "review.save": "保存审查设置",
      "review.saving": "正在保存审查设置…",
      "review.saved": "审查设置已保存。",
      "review.refused": "宿主拒绝了这些审查设置。未保存任何内容。",
      "review.invalid.route": "启用审查前请选择提供方和模型。",
      "review.invalid.ids": "最多使用 200 个非空且不超过 128 个字符的会话 ID。",
      "review.invalid.number": "{field} 必须是 {min} 到 {max} 之间的整数。",
      "review.run": "立即运行审查",
      "review.running": "正在审查…",
      "review.manualBanner": "手动审查会将筛选后的记录（包括工具调用及结果）发送至已保存的目标：{destination}。运行审查前不会发送任何数据。",
      "review.progress": "审查 {id} · {phase} · {calls}/{budget} 次工具调用",
      "review.phase.creating": "准备中",
      "review.phase.running": "运行中",
      "review.debug": "插件加载后跳过次数：{counts}",
      "review.skip.not-root": "非根会话",
      "review.skip.excluded": "已排除",
      "review.skip.not-due": "未达到审查阈值",
      "review.skip.queue-full": "队列已满",
      "review.skip.no-human": "无用户输入",
      "review.skip.route-changed": "路由已更改",
      "review.last": "上次审查",
      "review.recent": "最近审查",
      "review.none": "尚无审查记录。",
      "review.requiresReload": "需要重新加载插件",
      "review.available": "路由可用",
      "review.unavailable": "路由不可用",
      "review.eligible": "符合条件的回合",
      "review.noEligible": "没有符合条件的已完成回合在等待。",
      "review.selectSession": "符合条件的回合",
      "review.session": "会话 {id}，回合 {turn}",
      "review.sessionAt": "会话 {id}，回合 {turn}，{time}",
      "review.queued": "审查已排队。",
      "review.queueFailed": "审查未能排队：{reason}",
      "review.status.ok": "已完成",
      "review.status.partial": "部分完成",
      "review.status.failed": "失败",
      "review.status.skipped": "已跳过",
      "review.status.unknown": "未知",
      "review.applied": "{n} 项已应用",
      "review.staged": "{n} 项已暂存",
      "review.duration": "{ms} 毫秒",
      "review.toolCalls": "{n} 次工具调用",
      "review.result.none": "无更改",
      "review.result.memory": "记忆更改",
      "review.result.skill": "技能更改",
      "review.result.memory+skill": "记忆和技能更改",
      "review.error.AUTH": "身份验证失败",
      "review.error.RATE_LIMIT": "受到速率限制",
      "review.error.TIMEOUT": "超时",
      "review.error.NO_ADAPTER": "没有适配器",
      "review.error.CANCELLED": "已取消",
      "review.error.INVALID_OUTPUT": "输出无效",
      "review.error.UNAVAILABLE": "不可用",
      "review.error.NO_ROUTE": "没有可用于此次审查的提供方或模型",
      "review.error.NO_SEED": "没有可供此次审查使用的已完成会话记录",
      "review.error.SEED_TOO_LARGE": "会话记录超过设定的大小上限",
      "review.error.CREATE_FAILED": "无法启动审查代理",
      "review.error.SESSION_QUERY_UNAVAILABLE": "会话查询服务不可用",
      "review.error.AGENTS_UNAVAILABLE": "代理服务不可用",
      "review.error.ROUTE_CHANGED": "审查完成前路由已更改",
      "review.error.OTHER": "审查错误（{code}）",
      "review.recentHint": "计数由宿主生成。错误仅显示稳定的类别。",
      "review.cacheRead": "缓存读取 {tokens} 个 token",
      "review.cacheMiss": "缓存未命中",
      "review.runDisabled.reviewOff": "审查已关闭。请先启用并保存。",
      "review.runDisabled.routeMissing": "请先选择并保存提供方和模型。",
      "review.runDisabled.unavailable": "配置的路由不可用。",
      "review.runDisabled.noEligible": "没有符合条件的已完成回合在等待。",
      "review.runDisabled.busy": "已有审查正在运行。",
      "review.formUnavailable": "此运行时中设置不可用。",
      "memorySettings.title": "代理记忆限制",
      "memorySettings.writeApproval": "暂存前台写入",
      "memorySettings.writeApprovalHint": "前台写入会变为待处理更改；更正操作始终暂存。",
      "memorySettings.securityScan": "安全扫描",
      "memorySettings.securityScanHint": "扫描存储的文本。结构检查和技能扫描仍然开启。",
      "memorySettings.charLimit": "代理记忆字符限制",
      "memorySettings.maxPending": "待处理队列上限",
      "memorySettings.maxPendingHint": "保留供所有者审查的最大暂存项数。",
      "memorySettings.save": "保存代理记忆设置",
      "profileSettings.title": "个人资料限制",
      "profileSettings.charLimit": "个人资料字符限制",
      "profileSettings.save": "保存个人资料设置",
      "form.loading": "正在加载设置…",
      "form.unavailable": "dsh-memory 命名空间的配置不可用。编辑已禁用。",
      "form.readonly": "此部署的设置文档为只读。编辑已禁用。",
      "form.noRevision": "尚未获知设置修订号。在加载完成前编辑已禁用。",
      "form.refused": "宿主拒绝了此设置更改。请重新加载后重试。",
      "form.saved": "设置已保存。",
      "toast.staged": "已提议更改 · {n} 项等待批准",
      "toast.applied": "已应用更改 · {n}",
      "toast.verbose": "{applied} 项已应用 · {staged} 项等待批准",
      "toast.op.memoryAdded": "新增笔记：{n}",
      "toast.op.memoryPatched": "更新笔记：{n}",
      "toast.op.memoryRemoved": "删除笔记：{n}",
      "toast.op.memoryBatches": "记忆批次：{n}",
      "toast.op.userAdded": "新增个人资料笔记：{n}",
      "toast.op.userPatched": "更新个人资料笔记：{n}",
      "toast.op.userRemoved": "删除个人资料笔记：{n}",
      "toast.op.skillCreates": "技能提案：{n}",
      "toast.op.skillUpdates": "技能更新：{n}",
      "form.invalidNumber": "{field} 必须是 {min} 到 {max} 之间的整数。"
    };
    
    // src/client/locales.js
    function dictionary({ meta: _meta, ...entries }) {
      return Object.freeze(entries);
    }
    var dictionaries = Object.freeze({
      en: dictionary(en_default),
      zh: dictionary(zh_default)
    });
    
    // src/client/MemorySection.jsx
    var import_react7 = require("react");
    
    // src/client/defaults.js
    var DEFAULTS = Object.freeze({
      memoryCharLimit: 3200,
      userCharLimit: 2e3,
      writeApproval: false,
      securityScan: true,
      reviewEnabled: false,
      reviewMode: "automatic",
      reviewProvider: "",
      reviewModel: "",
      reviewRoute: "fixed",
      reviewCache: "safe",
      reviewMemoryNudgeTurns: 10,
      reviewSkillNudgeTurns: 10,
      reviewMaxToolCalls: 8,
      reviewMaxSteps: 12,
      reviewMaxSeedBytes: 256 * 1024,
      reviewExcludedSessionIds: Object.freeze([]),
      reviewReasoningEffort: "",
      reviewMaxOutputTokens: 8e3,
      reviewTimeoutMs: 18e4,
      reviewSkillsEnabled: false,
      reviewCooldownTurns: 0,
      reviewNotify: "on",
      maxPending: 20
    });
    var REVIEW_CONSENT_SAFE = "full-transcript-v1";
    var REVIEW_CONSENT_WARM = "full-transcript-warm-v1";
    var reviewConsentVersion = (cache) => cache === "warm" ? REVIEW_CONSENT_WARM : REVIEW_CONSENT_SAFE;
    function reviewConsentPlan(draft = {}, saved = {}) {
      const version = reviewConsentVersion(draft.reviewCache);
      const current = (saved.reviewConsentVersion ?? "") === version;
      const provider = stringValue(draft.reviewProvider, "").trim();
      const model = stringValue(draft.reviewModel, "").trim();
      const savedProvider = stringValue(saved.reviewProvider, "").trim();
      const savedModel = stringValue(saved.reviewModel, "").trim();
      const enabled = draft.reviewEnabled === true;
      const savedAdmitted = savedReviewRoute(saved).reviewEnabled;
      const fixed = draft.reviewRoute === "fixed";
      const changed = draft.reviewCache !== saved.reviewCache;
      const needsConsent = (enabled || draft.reviewCache === "warm") && (!current || changed || draft.reviewRoute !== saved.reviewRoute || enabled && !savedAdmitted || fixed && (provider !== savedProvider || model !== savedModel));
      return { version, needsConsent, writeVersion: needsConsent || changed && !enabled };
    }
    function cacheChoices(route) {
      return [
        { value: "safe", disabled: false },
        { value: "warm", disabled: route === "fixed" }
      ];
    }
    var BOUNDS = Object.freeze({
      memoryCharLimit: Object.freeze([400, 2e4]),
      userCharLimit: Object.freeze([300, 12e3]),
      maxPending: Object.freeze([1, 200]),
      reviewMemoryNudgeTurns: Object.freeze([0, 1e3]),
      reviewSkillNudgeTurns: Object.freeze([0, 1e3]),
      reviewMaxToolCalls: Object.freeze([1, 100]),
      reviewMaxSteps: Object.freeze([1, 100]),
      reviewMaxSeedBytes: Object.freeze([1, 4 * 1024 * 1024]),
      reviewMaxOutputTokens: Object.freeze([256, 8e3]),
      reviewTimeoutMs: Object.freeze([5e3, 6e5]),
      reviewCooldownTurns: Object.freeze([0, 1e3])
    });
    var FIELD_LABELS = Object.freeze({
      memoryCharLimit: "memorySettings.charLimit",
      userCharLimit: "profileSettings.charLimit",
      maxPending: "memorySettings.maxPending",
      reviewMemoryNudgeTurns: "review.memoryNudgeTurns",
      reviewSkillNudgeTurns: "review.skillNudgeTurns",
      reviewMaxToolCalls: "review.maxToolCalls",
      reviewMaxSteps: "review.maxSteps",
      reviewMaxSeedBytes: "review.maxSeedBytes",
      reviewMaxOutputTokens: "review.maxOutputTokens",
      reviewTimeoutMs: "review.timeoutMs",
      reviewCooldownTurns: "review.cooldownTurns"
    });
    function configGate(value) {
      if (value === void 0 || value === null) return "form.loading";
      if (value.status === "unavailable") return "form.unavailable";
      if (value.status === "loading") return "form.loading";
      if (value.writable !== true) return "form.readonly";
      if (value.revision === void 0 || value.revision === null) return "form.noRevision";
      if (value.value === null || typeof value.value !== "object" || Array.isArray(value.value)) return "form.loading";
      return null;
    }
    function boolValue(value, fallback) {
      return typeof value === "boolean" ? value : fallback;
    }
    function stringValue(value, fallback) {
      return typeof value === "string" ? value : fallback;
    }
    function numberValue(value, fallback) {
      return Number.isSafeInteger(value) ? value : fallback;
    }
    function enumValue(value, allowed, fallback) {
      return typeof value === "string" && allowed.includes(value) ? value : fallback;
    }
    function projectProfile(value) {
      return {
        userCharLimit: numberValue(value?.userCharLimit, DEFAULTS.userCharLimit)
      };
    }
    function projectAgentPolicy(value) {
      return {
        memoryCharLimit: numberValue(value?.memoryCharLimit, DEFAULTS.memoryCharLimit),
        writeApproval: boolValue(value?.writeApproval, DEFAULTS.writeApproval),
        securityScan: boolValue(value?.securityScan, DEFAULTS.securityScan),
        maxPending: numberValue(value?.maxPending, DEFAULTS.maxPending)
      };
    }
    function projectReview(value) {
      const excluded = Array.isArray(value?.reviewExcludedSessionIds) ? value.reviewExcludedSessionIds.filter((id) => typeof id === "string") : DEFAULTS.reviewExcludedSessionIds;
      const saved = savedReviewRoute(value);
      return {
        reviewEnabled: boolValue(value?.reviewEnabled, DEFAULTS.reviewEnabled),
        reviewMode: enumValue(value?.reviewMode, ["manual", "automatic"], "automatic"),
        reviewRoute: value?.reviewRouteChosen === true || saved.reviewProvider && saved.reviewModel ? saved.reviewRoute : "session",
        reviewCache: enumValue(value?.reviewCache, ["safe", "warm"], DEFAULTS.reviewCache),
        reviewProvider: stringValue(value?.reviewProvider, DEFAULTS.reviewProvider),
        reviewModel: stringValue(value?.reviewModel, DEFAULTS.reviewModel),
        reviewExcludedText: excluded.join("\n"),
        reviewReasoningEffort: stringValue(value?.reviewReasoningEffort, DEFAULTS.reviewReasoningEffort),
        reviewSkillsEnabled: boolValue(value?.reviewSkillsEnabled, DEFAULTS.reviewSkillsEnabled),
        reviewNotify: enumValue(value?.reviewNotify, ["off", "on", "verbose"], DEFAULTS.reviewNotify),
        reviewMemoryNudgeTurns: String(numberValue(value?.reviewMemoryNudgeTurns, DEFAULTS.reviewMemoryNudgeTurns)),
        reviewSkillNudgeTurns: String(numberValue(value?.reviewSkillNudgeTurns, DEFAULTS.reviewSkillNudgeTurns)),
        reviewMaxToolCalls: String(numberValue(value?.reviewMaxToolCalls, DEFAULTS.reviewMaxToolCalls)),
        reviewMaxSteps: String(numberValue(value?.reviewMaxSteps, DEFAULTS.reviewMaxSteps)),
        reviewMaxSeedBytes: String(numberValue(value?.reviewMaxSeedBytes, DEFAULTS.reviewMaxSeedBytes)),
        reviewMaxOutputTokens: String(numberValue(value?.reviewMaxOutputTokens, DEFAULTS.reviewMaxOutputTokens)),
        reviewTimeoutMs: String(numberValue(value?.reviewTimeoutMs, DEFAULTS.reviewTimeoutMs)),
        reviewCooldownTurns: String(numberValue(value?.reviewCooldownTurns, DEFAULTS.reviewCooldownTurns))
      };
    }
    function savedReviewRoute(value) {
      const reviewCache = enumValue(value?.reviewCache, ["safe", "warm"], DEFAULTS.reviewCache);
      const reviewRoute2 = enumValue(value?.reviewRoute, ["session", "fixed"], DEFAULTS.reviewRoute);
      return {
        // Mirrors Host `reviewAdmitted`: a warm review cannot run on a fixed route,
        // and the stored consent version must match the saved cache mode.
        reviewEnabled: value?.reviewEnabled === true && !(reviewCache === "warm" && reviewRoute2 === "fixed") && value?.reviewConsentVersion === reviewConsentVersion(reviewCache),
        reviewCache,
        reviewRoute: reviewRoute2,
        reviewMode: enumValue(value?.reviewMode, ["manual", "automatic"], DEFAULTS.reviewMode),
        reviewProvider: stringValue(value?.reviewProvider, DEFAULTS.reviewProvider).trim(),
        reviewModel: stringValue(value?.reviewModel, DEFAULTS.reviewModel).trim()
      };
    }
    function parseExcludedIds(text) {
      const lines = String(text ?? "").split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
      const error = lines.length > 200 || lines.some((id) => id.length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(id));
      return { ids: lines, error };
    }
    function parseInteger(value) {
      const text = String(value ?? "").trim();
      if (!/^-?\d+$/.test(text)) return null;
      const number = Number(text);
      return Number.isSafeInteger(number) ? number : null;
    }
    function inBounds(number, bounds) {
      return Number.isSafeInteger(number) && number >= bounds[0] && number <= bounds[1];
    }
    function rebaseConfigDraft(base, edits) {
      const draft = { ...base };
      let conflict = false;
      for (const [key, edit] of Object.entries(edits)) {
        draft[key] = edit.value;
        if (!Object.is(base[key], edit.from) && !Object.is(base[key], edit.value)) conflict = true;
      }
      return { draft, conflict };
    }
    
    // src/client/format.js
    var COUNT_KEYS = Object.freeze([
      "memoryAdded",
      "memoryPatched",
      "memoryRemoved",
      "userAdded",
      "userPatched",
      "userRemoved",
      "memoryBatches",
      "skillCreates",
      "skillUpdates"
    ]);
    function isRecord2(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }
    function countOf(value) {
      if (typeof value === "number") return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
      if (!isRecord2(value)) return 0;
      let total = 0;
      for (const item of Object.values(value)) {
        if (typeof item === "number" && Number.isFinite(item) && item > 0) total += Math.floor(item);
      }
      return total;
    }
    function countEntries(value) {
      if (!isRecord2(value)) return [];
      const entries = [];
      for (const key of COUNT_KEYS) {
        const item = value[key];
        if (typeof item === "number" && Number.isFinite(item) && item > 0) {
          entries.push({ key, count: Math.floor(item) });
        }
      }
      return entries;
    }
    function verboseDetails(t, event) {
      if (!isRecord2(event)) return [];
      const parts = [];
      for (const section of ["applied", "staged"]) {
        for (const entry of countEntries(event[section])) {
          parts.push(t("toast.op." + entry.key, { n: formatNumber(entry.count) }));
        }
      }
      return parts;
    }
    function formatNumber(value) {
      const number = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(number)) return "—";
      try {
        return number.toLocaleString();
      } catch {
        return String(number);
      }
    }
    function formatDateTime(value) {
      if (typeof value !== "string") return "";
      const ms = Date.parse(value);
      if (!Number.isFinite(ms)) return "";
      try {
        return new Intl.DateTimeFormat(void 0, { dateStyle: "medium", timeStyle: "short" }).format(ms);
      } catch {
        return new Date(ms).toISOString();
      }
    }
    function relativeTime(t, value, now = Date.now()) {
      const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
      if (!Number.isFinite(ms)) return t("pending.relative.unknown");
      const minutes = Math.max(0, Math.floor((now - ms) / 6e4));
      if (minutes < 1) return t("pending.relative.justNow");
      if (minutes < 60) return t("pending.relative.minutes", { n: formatNumber(minutes) });
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return t("pending.relative.hours", { n: formatNumber(hours) });
      const days = Math.floor(hours / 24);
      if (days < 7) return t("pending.relative.days", { n: formatNumber(days) });
      return formatDateTime(value);
    }
    function sumReviewCounts(counts) {
      if (!isRecord2(counts)) return 0;
      let total = 0;
      for (const key of COUNT_KEYS) {
        const count = counts[key];
        if (Number.isSafeInteger(count) && count > 0) total += count;
      }
      return total;
    }
    function reviewTotals(record) {
      return {
        applied: sumReviewCounts(record?.applied),
        staged: sumReviewCounts(record?.staged)
      };
    }
    
    // src/client/hooks.js
    var import_react = require("react");
    function useApiSnapshot(api) {
      return (0, import_react.useSyncExternalStore)(api.subscribe, api.getSnapshot, api.getSnapshot);
    }
    function useFormSnapshot(form) {
      const subscribe = (0, import_react.useCallback)((listener) => form.subscribe(listener), [form]);
      const getSnapshot = (0, import_react.useCallback)(() => form.getSnapshot(), [form]);
      return (0, import_react.useSyncExternalStore)(subscribe, getSnapshot, getSnapshot);
    }
    function useConfigDraft(formSnapshot, project) {
      const [edits, setEdits] = (0, import_react.useState)({});
      const value = formSnapshot.value;
      if (value === null || typeof value !== "object" || Array.isArray(value)) return [null, null, null, false];
      const base = project(value);
      const { draft, conflict } = rebaseConfigDraft(base, edits);
      function setDraft(next) {
        if (next === null) {
          setEdits({});
          return;
        }
        const updated = {};
        for (const key of Object.keys(base)) {
          if (Object.is(next[key], base[key])) continue;
          const edit = edits[key];
          updated[key] = { value: next[key], from: edit && !Object.is(edit.value, base[key]) ? edit.from : base[key] };
        }
        setEdits(updated);
      }
      return [draft, setDraft, base, conflict];
    }
    
    // src/client/primitives.jsx
    var import_react2 = require("react");
    var import_jsx_runtime = require("react/jsx-runtime");
    function Alert({ tone = "info", role, children }) {
      const toneClass = tone === "error" ? "dm-alertError" : tone === "warn" ? "dm-alertWarn" : "dm-alertInfo";
      return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dm-alert " + toneClass, role, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dm-alertText", children }) });
    }
    function AlertWithActions({ tone = "error", children, actions }) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dm-alert " + (tone === "error" ? "dm-alertError" : "dm-alertInfo"), role: "alert", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dm-alertText", children }),
        actions ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dm-alertActions", children: actions }) : null
      ] });
    }
    function SwitchControl({ label, hint, checked, disabled = false, onChange }) {
      const labelId = (0, import_react2.useId)();
      const hintId = (0, import_react2.useId)();
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dm-switchRow", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dm-switchText", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-fieldLabel", id: labelId, children: label }),
          hint ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-hint", id: hintId, children: hint }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            role: "switch",
            "aria-checked": checked,
            "aria-labelledby": labelId,
            "aria-describedby": hint ? hintId : void 0,
            className: "dm-switch",
            disabled,
            onClick: () => {
              onChange(!checked);
            },
            children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-switchThumb", "aria-hidden": "true" })
          }
        )
      ] });
    }
    function NumberField({ label, hint, value, onChange, disabled = false, min, max, error }) {
      const id = (0, import_react2.useId)();
      const hintId = (0, import_react2.useId)();
      const errorId = (0, import_react2.useId)();
      const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ");
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dm-field", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("label", { className: "dm-fieldLabel", htmlFor: id, children: label }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            id,
            className: "dm-input",
            type: "number",
            inputMode: "numeric",
            step: "1",
            min,
            max,
            value,
            disabled,
            "aria-invalid": error ? "true" : void 0,
            "aria-describedby": describedBy.length > 0 ? describedBy : void 0,
            onChange: (event) => {
              onChange(event.target.value);
            }
          }
        ),
        hint ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-hint", id: hintId, children: hint }) : null,
        error ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-error", id: errorId, children: error }) : null
      ] });
    }
    function RadioGroup({ legend, hint, value, options, disabled = false, onChange }) {
      const name = (0, import_react2.useId)();
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("fieldset", { className: "dm-radioGroup", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("legend", { children: legend }),
        hint ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-hint", children: hint }) : null,
        options.map((option) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "dm-radioRow", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              type: "radio",
              name,
              value: option.value,
              checked: value === option.value,
              disabled: disabled || option.disabled === true,
              onChange: () => {
                onChange(option.value);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dm-radioText", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-radioLabel", children: option.label }),
            option.hint ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-radioHint", children: option.hint }) : null
          ] })
        ] }, option.value))
      ] });
    }
    function CheckRow({ checked, onChange, disabled = false, children }) {
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "dm-checkRow", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "input",
          {
            type: "checkbox",
            checked,
            disabled,
            onChange: (event) => {
              onChange(event.target.checked);
            }
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children })
      ] });
    }
    function SavedStatus({ saved, saving, savedText, savingText }) {
      if (saving) return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-hint", role: "status", children: savingText });
      if (saved) return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dm-success", role: "status", children: savedText });
      return null;
    }
    
    // src/client/PendingPanel.jsx
    var import_react3 = require("react");
    
    // src/client/diff.js
    var MAX_CELLS = 2e5;
    var MAX_LINES = 600;
    var MAX_SEQUENCE = 900;
    function isRecord3(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }
    function entriesOf(text) {
      if (typeof text !== "string" || text.length === 0) return [];
      return text.split(/^§$/m).map((part) => part.replace(/^\n/, "").replace(/\n$/, "")).filter((part) => part.trim().length > 0);
    }
    function linesOf(text) {
      if (typeof text !== "string" || text.length === 0) return [];
      const lines = text.split("\n");
      if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
      return lines;
    }
    function diffSequences(before, after) {
      const a = before.length > MAX_SEQUENCE ? before.slice(0, MAX_SEQUENCE) : before;
      const b = after.length > MAX_SEQUENCE ? after.slice(0, MAX_SEQUENCE) : after;
      const truncatedSequence = before.length > MAX_SEQUENCE || after.length > MAX_SEQUENCE;
      let operations;
      if (a.length === 0) {
        operations = b.map((text) => ({ type: "add", text }));
      } else if (b.length === 0) {
        operations = a.map((text) => ({ type: "remove", text }));
      } else if ((a.length + 1) * (b.length + 1) > MAX_CELLS) {
        operations = [
          ...a.map((text) => ({ type: "remove", text })),
          ...b.map((text) => ({ type: "add", text }))
        ];
      } else {
        const width = b.length + 1;
        const table = new Uint32Array((a.length + 1) * width);
        for (let i2 = a.length - 1; i2 >= 0; i2--) {
          for (let j2 = b.length - 1; j2 >= 0; j2--) {
            table[i2 * width + j2] = a[i2] === b[j2] ? table[(i2 + 1) * width + j2 + 1] + 1 : Math.max(table[(i2 + 1) * width + j2], table[i2 * width + j2 + 1]);
          }
        }
        operations = [];
        let i = 0;
        let j = 0;
        while (i < a.length && j < b.length) {
          if (a[i] === b[j]) {
            operations.push({ type: "same", text: a[i] });
            i++;
            j++;
          } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
            operations.push({ type: "remove", text: a[i] });
            i++;
          } else {
            operations.push({ type: "add", text: b[j] });
            j++;
          }
        }
        while (i < a.length) operations.push({ type: "remove", text: a[i++] });
        while (j < b.length) operations.push({ type: "add", text: b[j++] });
      }
      let added = 0;
      let removed = 0;
      for (const operation of operations) {
        if (operation.type === "add") added++;
        else if (operation.type === "remove") removed++;
      }
      return {
        added,
        removed,
        lines: operations.slice(0, MAX_LINES),
        truncated: truncatedSequence || operations.length > MAX_LINES
      };
    }
    function diffMemoryEntries(before, after) {
      return diffSequences(entriesOf(before), entriesOf(after));
    }
    function diffFileContent(before, after) {
      return diffSequences(linesOf(before), linesOf(after));
    }
    function readFileEntry(entry) {
      if (!isRecord3(entry)) return null;
      const path = typeof entry.path === "string" ? entry.path : "";
      if (path.length === 0) return null;
      const content = typeof entry.content === "string" ? entry.content : typeof entry.text === "string" ? entry.text : null;
      return { path, content };
    }
    function filesOf(side) {
      const files = /* @__PURE__ */ new Map();
      if (!isRecord3(side)) return files;
      const list = Array.isArray(side.files) ? side.files : typeof side.path === "string" ? [side] : [];
      for (const entry of list) {
        const file = readFileEntry(entry);
        if (file !== null) files.set(file.path, file);
      }
      return files;
    }
    function skillFileViews(before, after) {
      const previous = filesOf(before);
      const next = filesOf(after);
      const paths = [
        ...next.keys(),
        ...[...previous.keys()].filter((path) => !next.has(path))
      ];
      return paths.map((path) => {
        const oldFile = previous.get(path);
        const newFile = next.get(path);
        if (oldFile === void 0) {
          return { path, status: "new", before: null, after: newFile.content };
        }
        if (newFile === void 0) {
          return { path, status: "removed", before: oldFile.content, after: null };
        }
        if (oldFile.content === null || newFile.content === null) {
          return { path, status: "unknown", before: oldFile.content, after: newFile.content };
        }
        return {
          path,
          status: oldFile.content === newFile.content ? "unchanged" : "changed",
          before: oldFile.content,
          after: newFile.content
        };
      });
    }
    function skillViewsFromDetail(detail) {
      if (isRecord3(detail) && isRecord3(detail.skill) && Array.isArray(detail.skill.files)) {
        return detail.skill.files.filter(isRecord3).map((file) => {
          const path = typeof file.path === "string" ? file.path : "";
          const before = typeof file.beforeText === "string" ? file.beforeText : null;
          const after = typeof file.afterText === "string" ? file.afterText : null;
          let status;
          if (before === null && after === null) status = "unknown";
          else if (before === null) status = "new";
          else if (after === null) status = "removed";
          else if (before === after) status = "unchanged";
          else status = "changed";
          return { path, status, before, after };
        }).filter((view) => view.path.length > 0);
      }
      return skillFileViews(detail?.before, detail?.after);
    }
    
    // src/client/PendingPanel.jsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    function isRecord4(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }
    function kindLabel(t, row) {
      if (row.kind === "memory") return t("pending.kind.memory");
      if (row.kind === "skill") return t("pending.kind.skill");
      return t("pending.kind.unknown");
    }
    function sourceLabel(t, row) {
      if (row.source === "tool") return t("pending.source.tool");
      if (row.source === "review") return t("pending.source.review");
      return t("pending.source.unknown");
    }
    function targetLabel(t, row) {
      if (row.kind === "memory") {
        if (row.target === "user") return t("pending.target.user");
        if (row.target === "memory") return t("pending.target.memory");
        return t("pending.target.unknown");
      }
      if (row.kind === "skill") return row.name || row.target || t("pending.target.unknown");
      return row.name || row.target || t("pending.target.unknown");
    }
    function summaryLabel(t, row) {
      if (row.kind === "corrupt") return t("pending.summary.corrupt");
      const summary = typeof row.summary === "string" ? row.summary : "";
      if (row.kind === "memory") {
        const match = /^([0-9]{1,2}) entries? changed$/.exec(summary);
        if (match !== null) return t("pending.summary.changed", { n: formatNumber(Number(match[1])) });
        if (summary === "Memory change proposed") return t("pending.summary.proposed");
        return t("pending.summary.proposed");
      }
      if (summary.length > 0) return summary;
      return t("pending.summary.skill");
    }
    function TextDiff({ t, diff }) {
      const summary = t("pending.diff.changed", {
        added: formatNumber(diff.added),
        removed: formatNumber(diff.removed)
      });
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-detail", role: "group", "aria-label": t("pending.diff.after"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("p", { className: "dm-hint", children: [
          t("pending.diff.description"),
          " ",
          summary
        ] }),
        diff.lines.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "dm-diff", children: diff.lines.map((line, index) => {
          const tone = line.type === "add" ? "dm-diffAdd" : line.type === "remove" ? "dm-diffRemove" : "dm-diffSame";
          const prefix = line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
          return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-diffLine " + tone, children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dm-diffPrefix", "aria-hidden": "true", children: prefix }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: line.text.length > 0 ? line.text : " " })
          ] }, index);
        }) }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", children: t("pending.diff.empty") }),
        diff.truncated ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", children: t("pending.diff.truncated") }) : null
      ] });
    }
    function SkillFile({ t, view }) {
      const label = view.status === "new" ? t("pending.skill.newFile") : null;
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-file", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-filePath", children: t("pending.skill.file", { path: view.path }) }),
        label !== null ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", children: label }) : null,
        view.status === "unchanged" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", children: t("pending.skill.unchanged") }) : view.status === "unknown" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", children: t("pending.skill.contentUnavailable") }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(TextDiff, { t, diff: diffFileContent(view.before, view.after) })
      ] });
    }
    function PendingDetail({ t, record }) {
      if (record.loading) return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", role: "status", children: t("pending.detail.loading") });
      if (record.error !== null) {
        return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-error", role: "alert", children: t("pending.detail.error", { reason: errorText(t, record.error) }) });
      }
      const data = record.data;
      if (!isRecord4(data)) return null;
      const knownState = data.state === "pending" || data.state === "alreadyApplied" || data.state === "conflict" || data.state === "unavailable";
      const state = knownState ? data.state : "unavailable";
      const stateClass = state === "conflict" || state === "unavailable" ? "dm-state dm-stateError" : state === "alreadyApplied" ? "dm-state dm-stateWarn" : "dm-state";
      const storeError = isRecord4(data.error) && typeof data.error.code === "string" ? categoryFromStoreCode(data.error.code) : null;
      const isSkillDetail = data.kind === "skill" || isRecord4(data.skill);
      const skillViews = skillViewsFromDetail(data);
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-detail", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-detailHead", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: stateClass, children: t("pending.detail.state." + state) }),
          typeof data.sessionId === "string" && data.sessionId.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dm-meta dm-mono", children: t("pending.detail.session", { id: data.sessionId }) }) : null
        ] }),
        state === "alreadyApplied" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", children: t("pending.detail.alreadyAppliedHint") }) : null,
        state === "conflict" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", children: t("pending.detail.conflictHint") }) : null,
        storeError !== null ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-error", role: "alert", children: errorText(t, storeError) }) : null,
        skillViews.length > 0 ? skillViews.map((view) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(SkillFile, { t, view }, view.path)) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          TextDiff,
          {
            t,
            diff: isSkillDetail ? diffFileContent(data.before?.text, data.after?.text) : diffMemoryEntries(data.before?.text, data.after?.text)
          }
        )
      ] });
    }
    function PendingPanel({ t, api, state }) {
      const [openId, setOpenId] = (0, import_react3.useState)(null);
      const [detail, setDetail] = (0, import_react3.useState)({ loading: false, data: null, error: null });
      const [busyId, setBusyId] = (0, import_react3.useState)(null);
      const [confirmId, setConfirmId] = (0, import_react3.useState)(null);
      const [rowErrors, setRowErrors] = (0, import_react3.useState)({});
      const [tick, setTick] = (0, import_react3.useState)(0);
      const rows = Array.isArray(state?.pending) ? state.pending : [];
      const refresh = () => {
        void api.refresh({ silent: true });
        setTick((value) => value + 1);
      };
      (0, import_react3.useEffect)(() => {
        const onFocus = () => {
          void api.refresh({ silent: true });
          setTick((value) => value + 1);
        };
        const onVisibility = () => {
          if (document.visibilityState === "visible") onFocus();
        };
        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
          window.removeEventListener("focus", onFocus);
          document.removeEventListener("visibilitychange", onVisibility);
        };
      }, [api]);
      (0, import_react3.useEffect)(() => {
        if (openId === null) return void 0;
        const controller = new AbortController();
        setDetail({ id: openId, loading: true, data: null, error: null });
        api.pendingDetail(openId, { signal: controller.signal }).then(
          (data) => {
            setDetail({ id: openId, loading: false, data, error: null });
          },
          (failure) => {
            if (failure?.category === "aborted") return;
            setDetail({ id: openId, loading: false, data: null, error: failure?.category ?? "unknown" });
          }
        );
        return () => {
          controller.abort();
        };
      }, [openId, tick, api]);
      async function decide(row, action) {
        setBusyId(row.id);
        setRowErrors((current) => ({ ...current, [row.id]: null }));
        try {
          await api.decide(action, row.id);
          if (openId === row.id) setOpenId(null);
          setConfirmId(null);
          setTick((value) => value + 1);
        } catch (failure) {
          if (failure?.category === "aborted") return;
          setRowErrors((current) => ({ ...current, [row.id]: failure?.category ?? "unknown" }));
        } finally {
          setBusyId(null);
        }
      }
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-panel", role: "region", "aria-label": t("tab.pending"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "dm-actions", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "dm-secondary", onClick: refresh, children: t("pending.refresh") }) }),
        rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-empty", children: t("pending.empty") }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("ul", { className: "dm-list", children: rows.map((row) => {
          const expanded = openId === row.id;
          const busy = busyId === row.id;
          const rowError = rowErrors[row.id];
          return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("li", { className: "dm-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-rowHead", children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dm-chip", children: kindLabel(t, row) }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dm-rowTarget", children: targetLabel(t, row) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-meta", children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: sourceLabel(t, row) }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { "aria-hidden": "true", children: "·" }),
              row.createdAt && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("time", { dateTime: row.createdAt, children: relativeTime(t, row.createdAt) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-rowSummary", children: summaryLabel(t, row) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-rowActions", children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "button",
                {
                  type: "button",
                  className: "dm-secondary",
                  "aria-expanded": expanded,
                  onClick: () => {
                    setOpenId(expanded ? null : row.id);
                  },
                  children: expanded ? t("pending.collapse") : t("pending.expand")
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "dm-primary", disabled: busy || row.kind === "corrupt", onClick: () => {
                void decide(row, "approve");
              }, children: busy ? t("pending.busy") : t("pending.approve") }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "dm-danger", disabled: busy, onClick: () => {
                setConfirmId(row.id);
              }, children: t("pending.reject") })
            ] }),
            confirmId === row.id ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dm-confirm", role: "group", "aria-label": t("pending.rejectConfirm"), children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-confirmText", children: t("pending.rejectConfirm") }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "button",
                {
                  type: "button",
                  className: "dm-danger",
                  disabled: busy,
                  onClick: () => {
                    void decide(row, "reject");
                  },
                  children: t("pending.rejectConfirmAction")
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "dm-secondary", onClick: () => {
                setConfirmId(null);
              }, children: t("common.cancel") })
            ] }) : null,
            typeof rowError === "string" && rowError !== null ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(Alert, { tone: "error", role: "alert", children: [
              t("pending.actionFailed", { reason: errorText(t, rowError) }),
              rowError === "already-applied" ? " " + t("pending.detail.alreadyAppliedHint") : "",
              rowError === "conflict" ? " " + t("pending.detail.conflictHint") : ""
            ] }) : null,
            expanded ? detail.id === row.id ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(PendingDetail, { t, record: detail }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dm-hint", role: "status", children: t("pending.detail.loading") }) : null
          ] }, row.id);
        }) })
      ] });
    }
    
    // src/client/ReviewPanel.jsx
    var import_react4 = require("react");
    var import_jsx_runtime3 = require("react/jsx-runtime");
    var REVIEW_NUMBERS = Object.freeze([
      "reviewMemoryNudgeTurns",
      "reviewSkillNudgeTurns",
      "reviewMaxToolCalls",
      "reviewMaxSteps",
      "reviewMaxSeedBytes",
      "reviewMaxOutputTokens",
      "reviewTimeoutMs",
      "reviewCooldownTurns"
    ]);
    var REVIEW_ERROR_KEYS = Object.freeze({
      AUTH: "review.error.AUTH",
      RATE_LIMIT: "review.error.RATE_LIMIT",
      TIMEOUT: "review.error.TIMEOUT",
      NO_ADAPTER: "review.error.NO_ADAPTER",
      CANCELLED: "review.error.CANCELLED",
      INVALID_OUTPUT: "review.error.INVALID_OUTPUT",
      UNAVAILABLE: "review.error.UNAVAILABLE",
      NO_ROUTE: "review.error.NO_ROUTE",
      NO_SEED: "review.error.NO_SEED",
      SEED_TOO_LARGE: "review.error.SEED_TOO_LARGE",
      CREATE_FAILED: "review.error.CREATE_FAILED",
      SESSION_QUERY_UNAVAILABLE: "review.error.SESSION_QUERY_UNAVAILABLE",
      AGENTS_UNAVAILABLE: "review.error.AGENTS_UNAVAILABLE",
      ROUTE_CHANGED: "review.error.ROUTE_CHANGED"
    });
    function reviewErrorLabel(t, code) {
      return t(REVIEW_ERROR_KEYS[code] ?? "review.error.OTHER", { code });
    }
    function statusLabel(t, status) {
      if (status === "ok" || status === "partial" || status === "failed" || status === "skipped") {
        return t("review.status." + status);
      }
      return t("review.status.unknown");
    }
    function TextField({ label, value, placeholder, onChange, disabled = false, error, invalid = false }) {
      const id = (0, import_react4.useId)();
      const errorId = (0, import_react4.useId)();
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-field", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("label", { className: "dm-fieldLabel", htmlFor: id, children: label }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          "input",
          {
            id,
            className: "dm-input",
            type: "text",
            value,
            placeholder,
            disabled,
            spellCheck: false,
            autoComplete: "off",
            "aria-invalid": invalid || error ? "true" : void 0,
            "aria-describedby": error ? errorId : void 0,
            onChange: (event) => {
              onChange(event.target.value);
            }
          }
        ),
        error ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dm-error", id: errorId, children: error }) : null
      ] });
    }
    function ReviewPanel({ t, api, form, formSnapshot, state }) {
      const gate = configGate(formSnapshot);
      const [draft, setDraft, base, conflict] = useConfigDraft(formSnapshot, projectReview);
      const [consentFor, setConsentFor] = (0, import_react4.useState)(null);
      const [busy, setBusy] = (0, import_react4.useState)(false);
      const [error, setError] = (0, import_react4.useState)(null);
      const [saved, setSaved] = (0, import_react4.useState)(false);
      const [queued, setQueued] = (0, import_react4.useState)(false);
      const [runBusy, setRunBusy] = (0, import_react4.useState)(false);
      const [runError, setRunError] = (0, import_react4.useState)(null);
      const [selected, setSelected] = (0, import_react4.useState)("");
      const sessionSelectId = (0, import_react4.useId)();
      const excludedId = (0, import_react4.useId)();
      const excludedHintId = (0, import_react4.useId)();
      const reviewState = state !== null && state !== void 0 && state.review !== null && typeof state.review === "object" ? state.review : null;
      const eligible = reviewState !== null && Array.isArray(reviewState.eligible) ? reviewState.eligible : [];
      const progress = reviewState?.progress;
      const active = reviewState?.active === true || progress != null;
      const route = savedReviewRoute(formSnapshot?.value);
      const pollMs = active || queued ? 1e3 : route.reviewEnabled && route.reviewMode === "automatic" && reviewState?.available ? 5e3 : 0;
      const eligibleKey = eligible.map((entry) => entry.sessionId + ":" + String(entry.turn)).join("|");
      (0, import_react4.useEffect)(() => {
        if (eligibleKey.length === 0) {
          if (selected !== "") setSelected("");
          return;
        }
        const stillListed = eligible.some((entry) => entry.sessionId === selected);
        if (!stillListed) setSelected(eligible[0].sessionId);
      }, [eligibleKey]);
      (0, import_react4.useEffect)(() => {
        if (!saved) return void 0;
        const timer = setTimeout(() => {
          setSaved(false);
        }, 4e3);
        return () => {
          clearTimeout(timer);
        };
      }, [saved]);
      (0, import_react4.useEffect)(() => {
        if (!queued) return void 0;
        const timer = setTimeout(() => {
          setQueued(false);
        }, 3e3);
        return () => {
          clearTimeout(timer);
        };
      }, [queued]);
      (0, import_react4.useEffect)(() => {
        if (!pollMs) return void 0;
        const timer = setInterval(() => {
          void api.refresh({ silent: true });
        }, pollMs);
        return () => {
          clearInterval(timer);
        };
      }, [pollMs, api]);
      if (gate !== null || draft === null || base === null) {
        return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dm-panel", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Alert, { tone: "warn", children: t(gate ?? "form.loading") }) });
      }
      const provider = draft.reviewProvider.trim();
      const model = draft.reviewModel.trim();
      const fixed = draft.reviewRoute === "fixed";
      const destination = fixed ? provider && model ? `${provider}/${model}` : t("review.routeEmpty") : t("review.route.session");
      const errors = {};
      const parsedNumbers = {};
      for (const field of REVIEW_NUMBERS) {
        const bounds = BOUNDS[field];
        const parsed = parseInteger(draft[field]);
        parsedNumbers[field] = parsed;
        if (parsed === null || !inBounds(parsed, bounds)) {
          errors[field] = t("form.invalidNumber", {
            field: t(FIELD_LABELS[field]),
            min: formatNumber(bounds[0]),
            max: formatNumber(bounds[1])
          });
        }
      }
      const exclusions = parseExcludedIds(draft.reviewExcludedText);
      if (exclusions.error) errors.reviewExcludedSessionIds = t("review.invalid.ids");
      if (draft.reviewEnabled && fixed && (!provider || !model)) {
        errors.reviewProvider = t("review.invalid.route");
        errors.reviewModel = t("review.invalid.route");
      }
      const baseExclusions = parseExcludedIds(base.reviewExcludedText);
      const ops = [];
      const addOp = (field, value) => {
        ops.push({ op: "set", path: [field], value });
      };
      if (draft.reviewEnabled !== base.reviewEnabled) addOp("reviewEnabled", draft.reviewEnabled);
      if (draft.reviewMode !== base.reviewMode || draft.reviewEnabled && draft.reviewMode !== route.reviewMode) {
        addOp("reviewMode", draft.reviewMode);
      }
      if (draft.reviewRoute !== base.reviewRoute || draft.reviewEnabled && formSnapshot.value.reviewRouteChosen !== true) {
        addOp("reviewRoute", draft.reviewRoute);
        addOp("reviewRouteChosen", true);
      }
      if (draft.reviewCache !== base.reviewCache) addOp("reviewCache", draft.reviewCache);
      if (provider !== base.reviewProvider.trim()) addOp("reviewProvider", provider);
      if (model !== base.reviewModel.trim()) addOp("reviewModel", model);
      if (draft.reviewReasoningEffort.trim() !== base.reviewReasoningEffort.trim()) {
        addOp("reviewReasoningEffort", draft.reviewReasoningEffort.trim());
      }
      for (const field of REVIEW_NUMBERS) {
        if (parsedNumbers[field] !== parseInteger(base[field])) addOp(field, parsedNumbers[field]);
      }
      if (JSON.stringify(exclusions.ids) !== JSON.stringify(baseExclusions.ids)) {
        addOp("reviewExcludedSessionIds", exclusions.ids);
      }
      if (draft.reviewSkillsEnabled !== base.reviewSkillsEnabled) {
        addOp("reviewSkillsEnabled", draft.reviewSkillsEnabled);
      }
      if (draft.reviewNotify !== base.reviewNotify) addOp("reviewNotify", draft.reviewNotify);
      const { needsConsent, writeVersion, version: consentVersion } = reviewConsentPlan(draft, formSnapshot.value);
      const consentKey = JSON.stringify([draft.reviewCache, draft.reviewRoute, fixed ? provider : "", fixed ? model : ""]);
      if (writeVersion) addOp("reviewConsentVersion", consentVersion);
      const consentOk = !needsConsent || consentFor === consentKey;
      const invalid = Object.keys(errors).length > 0;
      const dirty = ops.length > 0;
      const runReasons = [];
      if (route.reviewEnabled !== true) runReasons.push("review.runDisabled.reviewOff");
      if (route.reviewRoute === "fixed" && (!route.reviewProvider || !route.reviewModel)) {
        runReasons.push("review.runDisabled.routeMissing");
      }
      if (reviewState === null || reviewState.available !== true) runReasons.push("review.runDisabled.unavailable");
      if (eligible.length === 0) runReasons.push("review.runDisabled.noEligible");
      if (active || queued) runReasons.push("review.runDisabled.busy");
      const canRun = runReasons.length === 0 && !runBusy;
      const effectiveSession = eligible.some((entry) => entry.sessionId === selected) ? selected : eligible[0]?.sessionId ?? "";
      async function saveReview() {
        if (!dirty || invalid || busy || !consentOk || conflict) return;
        setBusy(true);
        setError(null);
        setSaved(false);
        try {
          const accepted = await form.mutate(ops, formSnapshot.revision);
          if (!accepted) {
            setError("form-refused");
            return;
          }
          setSaved(true);
          setConsentFor(null);
          void api.refresh({ silent: true, afterMutation: true });
        } catch (failure) {
          if (failure?.category === "aborted") return;
          setError(failure?.category ?? "unknown");
        } finally {
          setBusy(false);
        }
      }
      async function runReview() {
        if (!canRun || effectiveSession.length === 0) return;
        setRunBusy(true);
        setRunError(null);
        setQueued(false);
        try {
          await api.runReview(effectiveSession);
          setQueued(true);
        } catch (failure) {
          if (failure?.category === "aborted") return;
          setRunError(failure?.category ?? "unknown");
        } finally {
          setRunBusy(false);
        }
      }
      const modeOptions = [
        { value: "manual", label: t("review.mode.manual"), hint: draft.reviewMode === "manual" ? t("review.mode.manualHint") : void 0 },
        { value: "automatic", label: t("review.mode.automatic"), hint: draft.reviewMode === "automatic" ? t("review.mode.automaticHint") : void 0 }
      ];
      const notifyOptions = ["off", "on", "verbose"].map((value) => ({
        value,
        label: t("review.notify." + value),
        hint: draft.reviewNotify === value ? t("review.notify." + value + "Hint") : void 0
      }));
      const recent = reviewState !== null && Array.isArray(reviewState.recent) ? reviewState.recent : [];
      const debug = Object.entries(reviewState?.debug ?? {});
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-panel", children: [
        !route.reviewEnabled && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Alert, { tone: "info", children: t("review.intro") }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dm-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            SwitchControl,
            {
              label: t("review.enabled"),
              hint: t("review.enabledHint"),
              checked: draft.reviewEnabled,
              disabled: busy,
              onChange: (checked) => {
                setDraft({ ...draft, reviewEnabled: checked });
                setSaved(false);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            RadioGroup,
            {
              legend: t("review.route"),
              value: draft.reviewRoute,
              options: ["session", "fixed"].map((value) => ({ value, label: t("review.route." + value) })),
              disabled: busy,
              onChange: (value) => {
                setDraft({ ...draft, reviewRoute: value, reviewCache: value === "fixed" ? "safe" : draft.reviewCache });
                setConsentFor(null);
                setSaved(false);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            RadioGroup,
            {
              legend: t("review.cache"),
              value: draft.reviewCache,
              options: cacheChoices(draft.reviewRoute).map((choice) => ({
                value: choice.value,
                label: t("review.cache." + choice.value),
                hint: draft.reviewCache === choice.value ? t("review.cache." + choice.value + "Hint") : void 0,
                disabled: choice.disabled
              })),
              disabled: busy,
              onChange: (value) => {
                setDraft({ ...draft, reviewCache: value });
                setConsentFor(null);
                setSaved(false);
              }
            }
          ),
          fixed ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.cache.warmFixed") }) : null,
          fixed && /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-fieldGrid", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                TextField,
                {
                  label: t("review.provider"),
                  value: draft.reviewProvider,
                  placeholder: t("review.providerPlaceholder"),
                  disabled: busy,
                  error: errors.reviewProvider,
                  invalid: errors.reviewProvider !== void 0,
                  onChange: (value) => {
                    setDraft({ ...draft, reviewProvider: value });
                    setSaved(false);
                  }
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                TextField,
                {
                  label: t("review.model"),
                  value: draft.reviewModel,
                  placeholder: t("review.modelPlaceholder"),
                  disabled: busy,
                  error: errors.reviewModel,
                  invalid: errors.reviewModel !== void 0,
                  onChange: (value) => {
                    setDraft({ ...draft, reviewModel: value });
                    setSaved(false);
                  }
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.destination", { destination }) }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              TextField,
              {
                label: t("review.reasoningEffort"),
                value: draft.reviewReasoningEffort,
                placeholder: t("review.reasoningEffortPlaceholder"),
                disabled: busy,
                onChange: (value) => {
                  setDraft({ ...draft, reviewReasoningEffort: value });
                  setSaved(false);
                }
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.reasoningEffortHint") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            RadioGroup,
            {
              legend: t("review.mode"),
              value: draft.reviewMode,
              options: modeOptions,
              disabled: busy,
              onChange: (value) => {
                setDraft({ ...draft, reviewMode: value });
                setSaved(false);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            SwitchControl,
            {
              label: t("review.skills"),
              hint: t("review.skills.hint"),
              checked: draft.reviewSkillsEnabled,
              disabled: busy,
              onChange: (checked) => {
                setDraft({ ...draft, reviewSkillsEnabled: checked });
                setSaved(false);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-sharedNotice", children: t("review.skills.proposalOnly") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            RadioGroup,
            {
              legend: t("review.notify"),
              hint: t("review.notify.hint"),
              value: draft.reviewNotify,
              options: notifyOptions,
              disabled: busy,
              onChange: (value) => {
                setDraft({ ...draft, reviewNotify: value });
                setSaved(false);
              }
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dm-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h3", { className: "dm-cardTitle", children: t("review.privacy.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.privacyConsent", { destination }) }),
          draft.reviewCache === "warm" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("ul", { className: "dm-plainList", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("li", { children: t("review.privacy.warmTranscript") }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("li", { children: t("review.privacy.warmSecrets") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.privacy.warmPersisted") })
          ] }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("ul", { className: "dm-plainList", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("li", { children: t("review.privacy.transcript") }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("li", { children: t("review.privacy.memory") }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("li", { children: t("review.privacy.catalog") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.privacy.omitted") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.privacy.persisted") })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.privacy.retention") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.privacy.redaction") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.privacy.remote") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.privacy.skills") }),
          needsConsent ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            CheckRow,
            {
              checked: consentFor === consentKey,
              disabled: busy,
              onChange: (checked) => {
                setConsentFor(checked ? consentKey : null);
              },
              children: draft.reviewCache === "warm" ? t("review.consent.warmCheckbox", { destination }) : t("review.consent.checkbox", { destination })
            }
          ) : null,
          needsConsent ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t(draft.reviewCache === "warm" ? "review.consent.warmRequired" : "review.consent.required") }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("section", { className: "dm-card", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("label", { className: "dm-fieldLabel", htmlFor: excludedId, children: t("review.excluded") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            "textarea",
            {
              id: excludedId,
              className: "dm-editor dm-textarea-small",
              rows: 4,
              value: draft.reviewExcludedText,
              placeholder: t("review.excludedPlaceholder"),
              disabled: busy,
              spellCheck: false,
              "aria-invalid": errors.reviewExcludedSessionIds ? "true" : void 0,
              "aria-describedby": excludedHintId,
              onChange: (event) => {
                setDraft({ ...draft, reviewExcludedText: event.target.value });
                setSaved(false);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dm-hint", id: excludedHintId, children: t("review.excludedHint") }),
          errors.reviewExcludedSessionIds ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dm-error", role: "alert", children: errors.reviewExcludedSessionIds }) : null
        ] }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dm-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h3", { className: "dm-cardTitle", children: t("review.limits") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.cadenceHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dm-fieldGrid", children: REVIEW_NUMBERS.map((field) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            NumberField,
            {
              label: t(FIELD_LABELS[field]),
              value: draft[field],
              min: BOUNDS[field][0],
              max: BOUNDS[field][1],
              error: errors[field],
              disabled: busy,
              onChange: (value) => {
                setDraft({ ...draft, [field]: value });
                setSaved(false);
              }
            },
            field
          )) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.limitsHint") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            "button",
            {
              type: "button",
              className: "dm-primary",
              disabled: busy || !dirty || invalid || !consentOk || conflict,
              onClick: () => {
                void saveReview();
              },
              children: busy ? t("review.saving") : t("review.save")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(SavedStatus, { saved, saving: false, savedText: t("review.saved"), savingText: t("review.saving") }),
          conflict && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("button", { type: "button", className: "dm-secondary", onClick: () => {
            setDraft(null);
            setConsentFor(null);
          }, children: t("form.discardDraft") })
        ] }),
        conflict && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-error", role: "alert", children: t("form.draftConflict") }),
        error !== null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Alert, { tone: "error", role: "alert", children: error === "form-refused" ? t("review.refused") : errorText(t, error) }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dm-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h3", { className: "dm-cardTitle", children: t("review.eligible") }),
          route.reviewEnabled && route.reviewMode === "manual" && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Alert, { tone: "info", children: t("review.manualBanner", {
            destination: route.reviewRoute === "session" ? t("review.route.session") : `${route.reviewProvider}/${route.reviewModel}`
          }) }),
          reviewState?.available === false && reviewState.availableReason && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: reviewErrorLabel(t, reviewState.availableReason) }),
          progress && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-meta", role: "status", children: t("review.progress", {
            id: progress.jobId,
            phase: progress.phase === "creating" || progress.phase === "running" ? t("review.phase." + progress.phase) : progress.phase,
            calls: formatNumber(progress.toolCalls),
            budget: formatNumber(progress.budget)
          }) }),
          debug.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.debug", {
            counts: debug.map(([key, count]) => t("review.skip." + key) + ": " + formatNumber(count)).join(" · ")
          }) }),
          eligible.length > 1 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("label", { className: "dm-fieldLabel", htmlFor: sessionSelectId, children: t("review.selectSession") }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "select",
              {
                id: sessionSelectId,
                className: "dm-select",
                value: effectiveSession,
                onChange: (event) => {
                  setSelected(event.target.value);
                },
                children: eligible.map((entry) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: entry.sessionId, children: t("review.sessionAt", {
                  id: entry.sessionId,
                  turn: formatNumber(entry.turn),
                  time: relativeTime(t, entry.at)
                }) }, entry.sessionId + ":" + String(entry.turn)))
              }
            )
          ] }) : eligible.length === 1 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.sessionAt", {
            id: eligible[0].sessionId,
            turn: formatNumber(eligible[0].turn),
            time: relativeTime(t, eligible[0].at)
          }) }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.noEligible") }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-actions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              "button",
              {
                type: "button",
                className: "dm-primary",
                disabled: !canRun || active,
                onClick: () => {
                  void runReview();
                },
                children: runBusy || active ? t("review.running") : t("review.run")
              }
            ),
            queued ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dm-success", role: "status", children: t("review.queued") }) : null
          ] }),
          runReasons.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ul", { className: "dm-plainList", children: [...new Set(runReasons)].map((reason) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("li", { children: t(reason) }, reason)) }) : null,
          runError !== null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Alert, { tone: "error", role: "alert", children: t("review.queueFailed", { reason: errorText(t, runError) }) }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dm-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h3", { className: "dm-cardTitle", children: t("review.recent") }),
          recent.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-empty", children: t("review.none") }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("ul", { className: "dm-list", children: recent.map((record, index) => {
            const totals = reviewTotals(record);
            const cacheReadTokens = Number.isSafeInteger(record.cacheReadTokens) ? record.cacheReadTokens : 0;
            const cacheLabel = record.cacheMiss === true ? t("review.cacheMiss") : cacheReadTokens > 0 ? t("review.cacheRead", { tokens: formatNumber(cacheReadTokens) }) : null;
            return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("li", { className: "dm-row", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-rowHead", children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dm-chip", children: statusLabel(t, record.status) }),
                record.result !== null && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dm-meta", children: t("review.result." + record.result) }),
                record.ts !== null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("time", { className: "dm-meta", dateTime: record.ts, children: formatDateTime(record.ts) }) : null,
                record.model !== null && record.model.provider.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "dm-meta dm-mono", children: [
                  record.model.provider,
                  "/",
                  record.model.model
                ] }) : null
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dm-meta", children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: t("review.applied", { n: formatNumber(totals.applied) }) }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { "aria-hidden": "true", children: "·" }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: t("review.staged", { n: formatNumber(totals.staged) }) }),
                record.toolCalls !== null && /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { "aria-hidden": "true", children: "·" }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: t("review.toolCalls", { n: formatNumber(record.toolCalls) }) })
                ] }),
                record.durationMs !== null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { "aria-hidden": "true", children: "·" }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: t("review.duration", { ms: formatNumber(record.durationMs) }) })
                ] }) : null,
                cacheLabel !== null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { "aria-hidden": "true", children: "·" }),
                  /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: cacheLabel })
                ] }) : null
              ] }),
              (record.error ?? record.reason) !== null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-meta", children: reviewErrorLabel(t, record.error ?? record.reason) }) : null
            ] }, (record.jobId ?? record.ts ?? "record") + ":" + String(index));
          }) }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dm-hint", children: t("review.recentHint") })
        ] })
      ] });
    }
    
    // src/client/SettingsCards.jsx
    var import_react5 = require("react");
    var import_jsx_runtime4 = require("react/jsx-runtime");
    function ActivationCard({ t, state }) {
      const titleId = (0, import_react5.useId)();
      const activation = state?.activation ?? {};
      const flag = (value) => value === true ? t("activation.on") : t("activation.off");
      const rows = [
        ["activation.root", state?.root ?? t("state.notAvailable"), true],
        ["activation.enabled", flag(activation.enabled), false],
        ["activation.memoryEnabled", flag(activation.memoryEnabled), false],
        ["activation.userEnabled", flag(activation.userEnabled), false],
        ["activation.storageDir", activation.storageDir || t("activation.defaultRoot"), false]
      ];
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dm-card", "aria-labelledby": titleId, children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("div", { className: "dm-cardHead", children: /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { className: "dm-cardTitle", id: titleId, children: t("activation.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dm-cardHint", children: t("activation.restartRequired") })
        ] }) }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("dl", { className: "dm-kv", children: rows.map(([key, value, mono]) => /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dm-kvRow", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("dt", { className: "dm-kvKey", children: t(key) }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("dd", { className: "dm-kvValue" + (mono ? " dm-mono" : ""), children: value })
        ] }, key)) })
      ] });
    }
    function failureCategory(failure) {
      if (failure === void 0 || failure === null) return null;
      if (failure.category === "aborted") return null;
      return typeof failure.category === "string" ? failure.category : "unknown";
    }
    function ProfileSettingsCard({ t, form, formSnapshot, api }) {
      const titleId = (0, import_react5.useId)();
      const gate = configGate(formSnapshot);
      const [draft, setDraft, base, conflict] = useConfigDraft(formSnapshot, projectProfile);
      const [busy, setBusy] = (0, import_react5.useState)(false);
      const [error, setError] = (0, import_react5.useState)(null);
      const [saved, setSaved] = (0, import_react5.useState)(false);
      (0, import_react5.useEffect)(() => {
        if (!saved) return void 0;
        const timer = setTimeout(() => {
          setSaved(false);
        }, 4e3);
        return () => {
          clearTimeout(timer);
        };
      }, [saved]);
      if (gate !== null || draft === null || base === null) {
        return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dm-card", "aria-labelledby": titleId, children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { className: "dm-cardTitle", id: titleId, children: t("profileSettings.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(Alert, { tone: "warn", children: t(gate ?? "form.loading") })
        ] });
      }
      const bounds = BOUNDS.userCharLimit;
      const parsed = parseInteger(draft.userCharLimit);
      const fieldError = parsed === null || !inBounds(parsed, bounds) ? t("form.invalidNumber", {
        field: t(FIELD_LABELS.userCharLimit),
        min: formatNumber(bounds[0]),
        max: formatNumber(bounds[1])
      }) : null;
      const dirty = parsed !== base.userCharLimit;
      async function save() {
        if (fieldError !== null || !dirty || busy || conflict) return;
        setBusy(true);
        setError(null);
        try {
          const accepted = await form.mutate(
            [{ op: "set", path: ["userCharLimit"], value: parsed }],
            formSnapshot.revision
          );
          if (!accepted) {
            setError("form-refused");
            return;
          }
          setSaved(true);
          void api.refresh({ silent: true, afterMutation: true });
        } catch (failure) {
          const category = failureCategory(failure);
          if (category !== null) setError(category);
        } finally {
          setBusy(false);
        }
      }
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dm-card", "aria-labelledby": titleId, children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { className: "dm-cardTitle", id: titleId, children: t("profileSettings.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          NumberField,
          {
            label: t("profileSettings.charLimit"),
            value: draft.userCharLimit,
            min: bounds[0],
            max: bounds[1],
            error: fieldError,
            disabled: busy,
            onChange: (value) => {
              setDraft({ ...draft, userCharLimit: value });
              setSaved(false);
            }
          }
        ),
        error !== null ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dm-error", role: "alert", children: errorText(t, error) }) : null,
        conflict && /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dm-error", role: "alert", children: t("form.draftConflict") }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dm-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            "button",
            {
              type: "button",
              className: "dm-primary",
              disabled: busy || !dirty || fieldError !== null || conflict,
              onClick: () => {
                void save();
              },
              children: busy ? t("saving") : t("profileSettings.save")
            }
          ),
          conflict && /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "dm-secondary", onClick: () => setDraft(null), children: t("form.discardDraft") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SavedStatus, { saved, saving: false, savedText: t("form.saved"), savingText: t("saving") })
        ] })
      ] });
    }
    function AgentPolicyCard({ t, form, formSnapshot, api }) {
      const titleId = (0, import_react5.useId)();
      const gate = configGate(formSnapshot);
      const [draft, setDraft, base, conflict] = useConfigDraft(formSnapshot, projectAgentPolicy);
      const [busy, setBusy] = (0, import_react5.useState)(false);
      const [error, setError] = (0, import_react5.useState)(null);
      const [saved, setSaved] = (0, import_react5.useState)(false);
      (0, import_react5.useEffect)(() => {
        if (!saved) return void 0;
        const timer = setTimeout(() => {
          setSaved(false);
        }, 4e3);
        return () => {
          clearTimeout(timer);
        };
      }, [saved]);
      if (gate !== null || draft === null || base === null) {
        return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dm-card", "aria-labelledby": titleId, children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { className: "dm-cardTitle", id: titleId, children: t("memorySettings.title") }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(Alert, { tone: "warn", children: t(gate ?? "form.loading") })
        ] });
      }
      const limitBounds = BOUNDS.memoryCharLimit;
      const queueBounds = BOUNDS.maxPending;
      const limit = parseInteger(draft.memoryCharLimit);
      const queue = parseInteger(draft.maxPending);
      const limitError = limit === null || !inBounds(limit, limitBounds) ? t("form.invalidNumber", {
        field: t(FIELD_LABELS.memoryCharLimit),
        min: formatNumber(limitBounds[0]),
        max: formatNumber(limitBounds[1])
      }) : null;
      const queueError = queue === null || !inBounds(queue, queueBounds) ? t("form.invalidNumber", {
        field: t(FIELD_LABELS.maxPending),
        min: formatNumber(queueBounds[0]),
        max: formatNumber(queueBounds[1])
      }) : null;
      const dirty = limit !== base.memoryCharLimit || queue !== base.maxPending || draft.writeApproval !== base.writeApproval || draft.securityScan !== base.securityScan;
      async function save() {
        if (limitError !== null || queueError !== null || !dirty || busy || conflict) return;
        const ops = [];
        if (limit !== base.memoryCharLimit) ops.push({ op: "set", path: ["memoryCharLimit"], value: limit });
        if (queue !== base.maxPending) ops.push({ op: "set", path: ["maxPending"], value: queue });
        if (draft.writeApproval !== base.writeApproval) ops.push({ op: "set", path: ["writeApproval"], value: draft.writeApproval });
        if (draft.securityScan !== base.securityScan) ops.push({ op: "set", path: ["securityScan"], value: draft.securityScan });
        setBusy(true);
        setError(null);
        try {
          const accepted = await form.mutate(ops, formSnapshot.revision);
          if (!accepted) {
            setError("form-refused");
            return;
          }
          setSaved(true);
          void api.refresh({ silent: true, afterMutation: true });
        } catch (failure) {
          const category = failureCategory(failure);
          if (category !== null) setError(category);
        } finally {
          setBusy(false);
        }
      }
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "dm-card", "aria-labelledby": titleId, children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("h3", { className: "dm-cardTitle", id: titleId, children: t("memorySettings.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dm-fieldGrid", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            NumberField,
            {
              label: t("memorySettings.charLimit"),
              value: draft.memoryCharLimit,
              min: limitBounds[0],
              max: limitBounds[1],
              error: limitError,
              disabled: busy,
              onChange: (value) => {
                setDraft({ ...draft, memoryCharLimit: value });
                setSaved(false);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            NumberField,
            {
              label: t("memorySettings.maxPending"),
              hint: t("memorySettings.maxPendingHint"),
              value: draft.maxPending,
              min: queueBounds[0],
              max: queueBounds[1],
              error: queueError,
              disabled: busy,
              onChange: (value) => {
                setDraft({ ...draft, maxPending: value });
                setSaved(false);
              }
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          SwitchControl,
          {
            label: t("memorySettings.writeApproval"),
            hint: t("memorySettings.writeApprovalHint"),
            checked: draft.writeApproval,
            disabled: busy,
            onChange: (checked) => {
              setDraft({ ...draft, writeApproval: checked });
              setSaved(false);
            }
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          SwitchControl,
          {
            label: t("memorySettings.securityScan"),
            hint: t("memorySettings.securityScanHint"),
            checked: draft.securityScan,
            disabled: busy,
            onChange: (checked) => {
              setDraft({ ...draft, securityScan: checked });
              setSaved(false);
            }
          }
        ),
        error !== null ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "dm-error", role: "alert", children: errorText(t, error) }) : null,
        conflict && /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("p", { className: "dm-error", role: "alert", children: [
          t("form.draftConflict"),
          " ",
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "dm-secondary", onClick: () => setDraft(null), children: t("form.discardDraft") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "dm-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            "button",
            {
              type: "button",
              className: "dm-primary",
              disabled: busy || !dirty || limitError !== null || queueError !== null || conflict,
              onClick: () => {
                void save();
              },
              children: busy ? t("saving") : t("memorySettings.save")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SavedStatus, { saved, saving: false, savedText: t("form.saved"), savingText: t("saving") })
        ] })
      ] });
    }
    
    // src/client/StoreEditor.jsx
    var import_react6 = require("react");
    var import_jsx_runtime5 = require("react/jsx-runtime");
    function StoreEditor({ t, api, target, store, limitFallback }) {
      const titleId = (0, import_react6.useId)();
      const editorId = (0, import_react6.useId)();
      const usageId = (0, import_react6.useId)();
      const noteId = (0, import_react6.useId)();
      const errorId = (0, import_react6.useId)();
      const initialText = typeof store?.text === "string" ? store.text : "";
      const [draft, setDraft] = (0, import_react6.useState)(initialText);
      const [loaded, setLoaded] = (0, import_react6.useState)({
        text: initialText,
        revision: typeof store?.revision === "string" ? store.revision : null
      });
      const [busy, setBusy] = (0, import_react6.useState)(false);
      const [error, setError] = (0, import_react6.useState)(null);
      const [saved, setSaved] = (0, import_react6.useState)(false);
      const draftRef = (0, import_react6.useRef)(draft);
      draftRef.current = draft;
      const loadedRef = (0, import_react6.useRef)(loaded);
      loadedRef.current = loaded;
      (0, import_react6.useEffect)(() => {
        if (store === null || store === void 0) return;
        const nextText = typeof store.text === "string" ? store.text : "";
        if (draftRef.current === loadedRef.current.text) {
          setDraft(nextText);
          setLoaded({
            text: nextText,
            revision: typeof store.revision === "string" ? store.revision : null
          });
        }
      }, [store?.text, store?.revision]);
      (0, import_react6.useEffect)(() => {
        if (!saved) return void 0;
        const timer = setTimeout(() => {
          setSaved(false);
        }, 4e3);
        return () => {
          clearTimeout(timer);
        };
      }, [saved]);
      if (!store) {
        return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(Alert, { tone: "error", children: t("error.unavailable") });
      }
      const limit = Number.isSafeInteger(store.usage?.limit) ? store.usage.limit : Number.isSafeInteger(limitFallback) ? limitFallback : 0;
      const used = draft.length;
      const over = limit > 0 && used > limit;
      const percent = limit > 0 ? Math.floor(used / limit * 100) : 0;
      const storeCategory = store.error?.code ? categoryFromStoreCode(store.error.code) : null;
      const readOnlyStore = store.enabled !== true || store.text === null;
      const unchanged = draft === loaded.text;
      const canSave = !busy && !over && !unchanged && loaded.revision !== null && !readOnlyStore;
      const usageText = t("usage", {
        used: formatNumber(used),
        limit: formatNumber(limit),
        percent: formatNumber(percent)
      });
      const describedBy = [usageId, noteId, error ? errorId : null].filter(Boolean).join(" ");
      const invalid = over || storeCategory !== null || error !== null;
      async function save() {
        if (!canSave) return;
        setBusy(true);
        setError(null);
        setSaved(false);
        try {
          const result = await api.write(target, draft, loadedRef.current.revision);
          const text = typeof result.text === "string" ? result.text : "";
          setDraft((current) => current === draft ? text : current);
          setLoaded({ text, revision: typeof result.revision === "string" ? result.revision : null });
          setSaved(true);
        } catch (failure) {
          if (failure?.category === "aborted") return;
          setError(failure?.category ?? "unknown");
        } finally {
          setBusy(false);
        }
      }
      function reload() {
        const text = typeof store?.text === "string" ? store.text : "";
        setDraft(text);
        setLoaded({ text, revision: typeof store?.revision === "string" ? store.revision : null });
        setError(null);
        setSaved(false);
        void api.refresh({ silent: true });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("section", { className: "dm-card", "aria-labelledby": titleId, children: [
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { className: "dm-cardHead", children: /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("h3", { className: "dm-cardTitle", id: titleId, children: t("store." + target + ".title") }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "dm-cardHint", children: t("store." + target + ".subtitle") })
        ] }) }),
        store.enabled !== true ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(Alert, { tone: "warn", children: t("editor.disabledStore") }) : null,
        store.text === null ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
          AlertWithActions,
          {
            actions: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { type: "button", className: "dm-secondary", onClick: reload, children: t("reload") }),
            children: t("editor.unreadable")
          }
        ) : null,
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("label", { className: "dm-label", htmlFor: editorId, children: t(target === "user" ? "editor.label.user" : "editor.label.memory") }),
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
          "textarea",
          {
            id: editorId,
            className: "dm-editor",
            value: draft,
            rows: 12,
            spellCheck: false,
            disabled: readOnlyStore,
            placeholder: t("editor.placeholder"),
            "aria-invalid": invalid ? "true" : void 0,
            "aria-describedby": describedBy,
            onChange: (event) => {
              setDraft(event.target.value);
              setSaved(false);
            }
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "dm-usage", children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { id: usageId, className: "dm-usageText" + (over ? " dm-usageTextOver" : ""), children: usageText }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
            "div",
            {
              className: "dm-usageTrack",
              role: "progressbar",
              "aria-label": t("usage.label"),
              "aria-valuemin": 0,
              "aria-valuemax": limit > 0 ? limit : 0,
              "aria-valuenow": Math.min(used, limit > 0 ? limit : 0),
              "aria-valuetext": usageText,
              children: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
                "div",
                {
                  className: "dm-usageFill" + (over ? " dm-usageFillOver" : ""),
                  style: { width: Math.min(100, Math.max(0, percent)) + "%" }
                }
              )
            }
          )
        ] }),
        over ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "dm-error", role: "status", children: t("editor.overLimit", { over: formatNumber(Math.max(0, used - limit)) }) }) : null,
        storeCategory !== null ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "dm-error", role: "alert", children: errorText(t, storeCategory) }) : null,
        error !== null ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "dm-error", id: errorId, role: "alert", children: errorText(t, error) }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "dm-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { type: "button", className: "dm-primary", onClick: () => {
            void save();
          }, disabled: !canSave, children: busy ? t("saving") : t("save") }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { type: "button", className: "dm-secondary", onClick: reload, disabled: busy, title: t("editor.reloadHint"), children: t("reload") }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(SavedStatus, { saved, saving: false, savedText: t("saved"), savingText: t("saving") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "dm-note", id: noteId, children: t("savedNextSession") })
      ] });
    }
    
    // src/client/MemorySection.jsx
    var import_jsx_runtime6 = require("react/jsx-runtime");
    var TABS = Object.freeze(["profile", "memory", "pending", "review"]);
    function MemorySection({ t, api, form }) {
      const snapshot = useApiSnapshot(api);
      const formSnapshot = useFormSnapshot(form);
      const [active, setActive] = (0, import_react7.useState)("profile");
      const baseId = (0, import_react7.useId)();
      const tabRefs = (0, import_react7.useRef)({});
      const state = snapshot.state;
      const pendingCount = state !== null && Array.isArray(state.pending) ? state.pending.length : 0;
      (0, import_react7.useEffect)(() => {
        void api.refresh({ silent: true });
      }, [api]);
      (0, import_react7.useEffect)(() => {
        const onFocus = () => {
          void api.refresh({ silent: true });
        };
        window.addEventListener("focus", onFocus);
        return () => {
          window.removeEventListener("focus", onFocus);
        };
      }, [api]);
      const tabId = (id) => baseId + "-tab-" + id;
      const panelId = (id) => baseId + "-panel-" + id;
      const onTabKeyDown = (event, index) => {
        const key = event.key;
        if (key !== "ArrowDown" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowLeft" && key !== "Home" && key !== "End") return;
        event.preventDefault();
        const last = TABS.length - 1;
        let next = index;
        if (key === "ArrowDown" || key === "ArrowRight") next = index === last ? 0 : index + 1;
        else if (key === "ArrowUp" || key === "ArrowLeft") next = index === 0 ? last : index - 1;
        else if (key === "Home") next = 0;
        else next = last;
        setActive(TABS[next]);
        const node = tabRefs.current[TABS[next]];
        if (node !== void 0) node.focus();
      };
      const value = formSnapshot !== void 0 && formSnapshot.value !== null && typeof formSnapshot.value === "object" && !Array.isArray(formSnapshot.value) ? formSnapshot.value : {};
      const userLimit = Number.isSafeInteger(value.userCharLimit) ? value.userCharLimit : DEFAULTS.userCharLimit;
      const memoryLimit = Number.isSafeInteger(value.memoryCharLimit) ? value.memoryCharLimit : DEFAULTS.memoryCharLimit;
      const refresh = () => {
        void api.refresh({ silent: false });
      };
      return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "dm-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("header", { className: "dm-header", children: [
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("h2", { className: "dm-title", children: t("title") }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("p", { className: "dm-subtitle", children: t("subtitle") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "dm-status", children: [
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "dm-statusLabel", children: t("state.root") }),
          state !== null && typeof state.root === "string" ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "dm-root", children: state.root }) : /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { children: t("state.notAvailable") }),
          snapshot.refreshing ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { role: "status", children: t("state.refreshing") }) : null
        ] }),
        snapshot.status === "loading" && state === null ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(Alert, { tone: "info", role: "status", children: t("state.loading") }) : null,
        snapshot.error !== null && state === null ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
          AlertWithActions,
          {
            tone: "error",
            actions: /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "dm-secondary", onClick: refresh, children: t("common.retry") }),
            children: errorText(t, snapshot.error)
          }
        ) : null,
        snapshot.error !== null && state !== null ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
          AlertWithActions,
          {
            tone: "error",
            actions: /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("button", { type: "button", className: "dm-secondary", onClick: refresh, children: t("common.retry") }),
            children: t("state.refreshFailed", { reason: errorText(t, snapshot.error) })
          }
        ) : null,
        state !== null && state.available !== true ? /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)(Alert, { tone: "warn", children: [
          t("state.unavailable"),
          " ",
          t("state.unavailableHint")
        ] }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "dm-layout", children: [
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("div", { className: "dm-tabs", role: "tablist", "aria-label": t("tablist.label"), "aria-orientation": "vertical", children: TABS.map((tab, index) => {
            const selected = tab === active;
            return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)(
              "button",
              {
                ref: (node) => {
                  tabRefs.current[tab] = node;
                },
                type: "button",
                role: "tab",
                id: tabId(tab),
                "aria-selected": selected,
                "aria-controls": panelId(tab),
                "aria-label": tab === "pending" ? t("tab.pendingCount", { n: formatNumber(pendingCount) }) : void 0,
                tabIndex: selected ? 0 : -1,
                className: "dm-tab",
                onClick: () => {
                  setActive(tab);
                },
                onKeyDown: (event) => {
                  onTabKeyDown(event, index);
                },
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "dm-tabLabel", children: t("tab." + tab) }),
                  tab === "pending" ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "dm-badge", "aria-hidden": "true", children: formatNumber(pendingCount) }) : null
                ]
              },
              tab
            );
          }) }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)(
            "div",
            {
              className: "dm-panel",
              role: "tabpanel",
              id: panelId(active),
              "aria-labelledby": tabId(active),
              tabIndex: 0,
              children: [
                active === "profile" ? /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)(import_jsx_runtime6.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
                    StoreEditor,
                    {
                      t,
                      api,
                      target: "user",
                      store: state?.stores?.user ?? null,
                      limitFallback: userLimit
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(ProfileSettingsCard, { t, form, formSnapshot, api }),
                  /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(ActivationCard, { t, state })
                ] }) : null,
                active === "memory" ? /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)(import_jsx_runtime6.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
                    StoreEditor,
                    {
                      t,
                      api,
                      target: "memory",
                      store: state?.stores?.memory ?? null,
                      limitFallback: memoryLimit
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(AgentPolicyCard, { t, form, formSnapshot, api })
                ] }) : null,
                active === "pending" ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(PendingPanel, { t, api, state }) : null,
                active === "review" ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(ReviewPanel, { t, api, form, formSnapshot, state }) : null
              ]
            }
          )
        ] })
      ] });
    }
    
    // src/client/MemoryToast.jsx
    var import_react8 = require("react");
    var import_jsx_runtime7 = require("react/jsx-runtime");
    var STORAGE_PREFIX = "dsh-memory:last:";
    var POLL_MS = 12e3;
    var DISMISS_MS = 6e3;
    function MemoryToast({ t, api }) {
      const [notice, setNotice] = (0, import_react8.useState)(null);
      const seqRef = (0, import_react8.useRef)(void 0);
      const identityRef = (0, import_react8.useRef)(null);
      (0, import_react8.useEffect)(() => {
        let disposed = false;
        let polling = false;
        let timer;
        const storageKey = (identity) => STORAGE_PREFIX + (identity === null ? "unavailable" : identity);
        const readHigh = (identity) => {
          try {
            const raw = window.sessionStorage.getItem(storageKey(identity));
            if (raw === null) return null;
            const number = Number(raw);
            return Number.isSafeInteger(number) && number >= 0 ? number : null;
          } catch {
            return null;
          }
        };
        const writeHigh = (identity, seq) => {
          try {
            window.sessionStorage.setItem(storageKey(identity), String(seq));
          } catch {
          }
        };
        const applyEvent = (event, mode) => {
          if (mode === "off") return;
          const applied = countOf(event?.applied);
          const staged = countOf(event?.staged);
          if (applied === 0 && staged === 0) return;
          setNotice({ mode, applied, staged, event, seq: seqRef.current });
        };
        const tick = async () => {
          if (disposed || polling) return;
          polling = true;
          try {
            if (seqRef.current === void 0) {
              const current = await api.pollLast(null);
              if (disposed) return;
              identityRef.current = current.identity;
              const persisted = readHigh(current.identity);
              seqRef.current = Math.max(current.seq, persisted === null ? 0 : persisted);
              writeHigh(current.identity, seqRef.current);
              return;
            }
            const result = await api.pollLast(seqRef.current);
            if (disposed) return;
            if (result.identity !== identityRef.current) {
              identityRef.current = result.identity;
              const persisted = readHigh(result.identity);
              seqRef.current = Math.max(result.seq, persisted === null ? 0 : persisted);
              writeHigh(result.identity, seqRef.current);
              return;
            }
            if (result.seq > seqRef.current) {
              seqRef.current = result.seq;
              writeHigh(result.identity, result.seq);
              if (result.event !== null && result.event !== void 0) applyEvent(result.event, result.mode);
            } else if (result.seq < seqRef.current) {
              seqRef.current = result.seq;
              writeHigh(result.identity, result.seq);
            }
          } catch {
          } finally {
            polling = false;
          }
        };
        void tick();
        timer = setInterval(() => {
          void tick();
        }, POLL_MS);
        return () => {
          disposed = true;
          clearInterval(timer);
        };
      }, [api]);
      (0, import_react8.useEffect)(() => {
        if (notice === null) return void 0;
        const timer = setTimeout(() => {
          setNotice(null);
        }, DISMISS_MS);
        return () => {
          clearTimeout(timer);
        };
      }, [notice]);
      if (notice === null) return null;
      const lines = [];
      if (notice.mode === "verbose") {
        lines.push(t("toast.verbose", {
          applied: formatNumber(notice.applied),
          staged: formatNumber(notice.staged)
        }));
        const details = verboseDetails(t, notice.event);
        if (details.length > 0) lines.push(details.join(" · "));
      } else {
        if (notice.applied > 0) lines.push(t("toast.applied", { n: formatNumber(notice.applied) }));
        if (notice.staged > 0) lines.push(t("toast.staged", { n: formatNumber(notice.staged) }));
      }
      if (lines.length === 0) return null;
      return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "dm-toast", role: "status", "aria-live": "polite", children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: "dm-toastBody", children: lines.map((line, index) => /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("p", { className: "dm-toastLine", children: line }, index)) }),
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
          "button",
          {
            type: "button",
            className: "dm-toastClose",
            "aria-label": t("common.close"),
            onClick: () => {
              setNotice(null);
            },
            children: "×"
          }
        )
      ] });
    }
    
    // src/client/styles.css
    var styles_default = "/* DSH Memory settings surface. All colors are theme tokens, so light and\n   dark compositions share one stylesheet. Class names are prefixed dm- because\n   this stylesheet is injected once for the plugin's slot entries. */\n\n.dm-section {\n  display: flex;\n  flex-direction: column;\n  gap: 16px;\n  min-width: 0;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-header {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.dm-title {\n  margin: 0;\n  font-size: 16px;\n  line-height: 24px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-subtitle {\n  margin: 0;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-status {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: baseline;\n  gap: 6px 14px;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dm-statusLabel {\n  font-weight: 500;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-root {\n  min-width: 0;\n  overflow-wrap: anywhere;\n  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-layout {\n  display: grid;\n  grid-template-columns: 152px minmax(0, 1fr);\n  gap: 20px;\n  min-width: 0;\n  align-items: start;\n}\n\n.dm-tabs {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  min-width: 0;\n}\n\n.dm-tab {\n  box-sizing: border-box;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  width: 100%;\n  min-height: 36px;\n  padding: 7px 10px;\n  border: none;\n  border-radius: var(--dsw-radius-md);\n  background: transparent;\n  color: var(--dsw-alias-label-primary);\n  font: inherit;\n  font-size: 14px;\n  line-height: 22px;\n  text-align: left;\n  cursor: pointer;\n}\n\n.dm-tab:hover {\n  background: var(--dsw-alias-interactive-bg-hover);\n}\n\n.dm-tab[aria-selected='true'] {\n  background: var(--dsw-alias-interactive-bg-active);\n  font-weight: 500;\n}\n\n.dm-tabLabel {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  white-space: nowrap;\n  text-overflow: ellipsis;\n}\n\n.dm-badge {\n  flex: none;\n  min-width: 20px;\n  padding: 0 6px;\n  border-radius: var(--dsw-radius-sm);\n  background: var(--dsw-alias-brand-primary);\n  color: var(--dsw-alias-label-primary-foreground);\n  font-size: 11px;\n  line-height: 18px;\n  text-align: center;\n  font-variant-numeric: tabular-nums;\n}\n\n.dm-panel {\n  display: flex;\n  flex-direction: column;\n  gap: 16px;\n  min-width: 0;\n}\n\n.dm-panel:focus-visible {\n  outline: 2px solid var(--dsw-alias-state-business-primary);\n  outline-offset: 4px;\n  border-radius: var(--dsw-radius-md);\n}\n\n.dm-card {\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n  min-width: 0;\n  padding: 14px 16px;\n  border: 0.5px solid var(--dsw-alias-settings-card-stroke);\n  border-radius: var(--dsw-radius-xl);\n  background: var(--dsw-alias-settings-card-fill);\n}\n\n.dm-cardHead {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 8px 16px;\n}\n\n.dm-cardTitle {\n  margin: 0;\n  font-size: 14px;\n  line-height: 22px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-cardHint {\n  margin: 2px 0 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dm-label {\n  font-size: 12px;\n  line-height: 18px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-editor,\n.dm-input {\n  box-sizing: border-box;\n  width: 100%;\n  border: 0.5px solid var(--dsw-alias-border-l4);\n  border-radius: var(--dsw-radius-md);\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  font: inherit;\n  font-size: 14px;\n  line-height: 22px;\n}\n\n.dm-input {\n  height: 32px;\n  padding: 0 10px;\n}\n\n.dm-editor {\n  min-height: 192px;\n  padding: 10px 12px;\n  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);\n  font-size: 13px;\n  line-height: 20px;\n  resize: vertical;\n  white-space: pre;\n  overflow-wrap: normal;\n  overflow-x: auto;\n}\n\n.dm-editor::placeholder,\n.dm-input::placeholder {\n  color: var(--dsw-alias-label-dimmed);\n}\n\n.dm-editor:focus-visible,\n.dm-input:focus-visible,\n.dm-select:focus-visible {\n  outline: 2px solid var(--dsw-alias-state-business-primary);\n  outline-offset: 1px;\n}\n\n.dm-editor[aria-invalid='true'],\n.dm-input[aria-invalid='true'] {\n  border-color: var(--dsw-alias-state-error-primary);\n}\n\n.dm-editor:disabled,\n.dm-input:disabled,\n.dm-select:disabled {\n  opacity: 0.6;\n  cursor: default;\n}\n\n.dm-select {\n  box-sizing: border-box;\n  width: 100%;\n  max-width: 100%;\n  height: 32px;\n  padding: 0 10px;\n  border: 0.5px solid var(--dsw-alias-border-l4);\n  border-radius: var(--dsw-radius-md);\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  font: inherit;\n  font-size: 14px;\n  line-height: 22px;\n  cursor: pointer;\n}\n\n.dm-textarea-small {\n  min-height: 88px;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n  font-family: inherit;\n  font-size: 13px;\n  line-height: 20px;\n}\n\n.dm-usage {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.dm-usageTrack {\n  position: relative;\n  height: 6px;\n  border-radius: var(--dsw-radius-sm);\n  background: var(--dsw-alias-bg-layer-3);\n  overflow: hidden;\n}\n\n.dm-usageFill {\n  height: 100%;\n  border-radius: inherit;\n  background: var(--dsw-alias-brand-primary);\n  transition: width 160ms ease;\n}\n\n.dm-usageFillOver {\n  background: var(--dsw-alias-state-error-primary);\n}\n\n.dm-usageText {\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-secondary);\n  font-variant-numeric: tabular-nums;\n}\n\n.dm-usageTextOver {\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dm-actions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.dm-spacer {\n  margin-left: auto;\n}\n\n.dm-primary,\n.dm-secondary,\n.dm-danger {\n  box-sizing: border-box;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 4px;\n  min-height: 32px;\n  padding: 0 12px;\n  border-radius: var(--dsw-radius-md);\n  font: inherit;\n  font-size: 13px;\n  line-height: 20px;\n  cursor: pointer;\n}\n\n.dm-primary {\n  border: none;\n  background: var(--dsw-alias-button-primary-fill);\n  color: var(--dsw-alias-label-primary-foreground);\n}\n\n.dm-primary:hover:not(:disabled) {\n  background: var(--dsw-alias-button-primary-hover);\n}\n\n.dm-secondary {\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  background: transparent;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-secondary:hover:not(:disabled) {\n  background: var(--dsw-alias-interactive-bg-hover);\n}\n\n.dm-danger {\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  background: transparent;\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dm-danger:hover:not(:disabled) {\n  background: var(--dsw-alias-interactive-bg-hover-danger);\n}\n\n.dm-primary:disabled,\n.dm-secondary:disabled,\n.dm-danger:disabled {\n  opacity: 0.5;\n  cursor: default;\n}\n\n.dm-note,\n.dm-hint {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dm-success {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-state-success-primary);\n}\n\n.dm-alert {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: flex-start;\n  gap: 8px 12px;\n  padding: 10px 12px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: var(--dsw-radius-md);\n  background: var(--dsw-alias-bg-layer-1);\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-alertText {\n  flex: 1 1 220px;\n  min-width: 0;\n}\n\n.dm-alertActions {\n  display: flex;\n  gap: 8px;\n}\n\n.dm-alertError {\n  border-color: var(--dsw-alias-state-error-primary);\n}\n\n.dm-alertError .dm-alertText {\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dm-alertWarn {\n  border-color: var(--dsw-alias-state-warn-primary);\n}\n\n.dm-alertInfo {\n  border-color: var(--dsw-alias-border-l2);\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-error {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dm-fieldGrid {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));\n  gap: 12px;\n}\n\n.dm-field {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  min-width: 0;\n}\n\n.dm-fieldLabel {\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-kv {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  margin: 0;\n}\n\n.dm-kvRow {\n  display: grid;\n  grid-template-columns: minmax(140px, 220px) minmax(0, 1fr);\n  gap: 8px 16px;\n  font-size: 13px;\n  line-height: 20px;\n}\n\n.dm-kvKey {\n  margin: 0;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-kvValue {\n  margin: 0;\n  min-width: 0;\n  color: var(--dsw-alias-label-primary);\n  overflow-wrap: anywhere;\n}\n\n.dm-switchRow {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 10px 16px;\n}\n\n.dm-switchText {\n  flex: 1 1 280px;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.dm-switch {\n  box-sizing: border-box;\n  position: relative;\n  flex: none;\n  width: 40px;\n  height: 24px;\n  padding: 0;\n  border: none;\n  border-radius: var(--dsw-radius-lg);\n  background: var(--dsw-alias-border-l3);\n  cursor: pointer;\n  transition: background 120ms ease;\n}\n\n.dm-switch[aria-checked='true'] {\n  background: var(--dsw-alias-brand-primary);\n}\n\n.dm-switch:disabled {\n  opacity: 0.5;\n  cursor: default;\n}\n\n.dm-switchThumb {\n  position: absolute;\n  top: 2px;\n  left: 2px;\n  width: 20px;\n  height: 20px;\n  border-radius: var(--dsw-radius-lg);\n  background: var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground));\n  transition: transform 120ms ease;\n}\n\n.dm-switch[aria-checked='true'] .dm-switchThumb {\n  transform: translateX(16px);\n}\n\n.dm-radioGroup {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  margin: 0;\n  padding: 0;\n  border: none;\n}\n\n.dm-radioGroup > legend {\n  padding: 0;\n  margin-bottom: 2px;\n  font-size: 12px;\n  line-height: 18px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-radioRow {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: flex-start;\n  gap: 8px;\n  font-size: 13px;\n  line-height: 20px;\n}\n\n.dm-radioRow input {\n  margin: 2px 0 0;\n  accent-color: var(--dsw-alias-brand-primary);\n}\n\n.dm-radioText {\n  display: flex;\n  flex-direction: column;\n  gap: 1px;\n  min-width: 0;\n}\n\n.dm-radioLabel {\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-radioHint {\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dm-checkRow {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-checkRow input {\n  margin: 2px 0 0;\n  accent-color: var(--dsw-alias-brand-primary);\n}\n\n.dm-plainList {\n  margin: 0;\n  padding-left: 18px;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-list {\n  list-style: none;\n  margin: 0;\n  padding: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.dm-row {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: 12px 14px;\n  border: 0.5px solid var(--dsw-alias-settings-card-stroke);\n  border-radius: var(--dsw-radius-xl);\n  background: var(--dsw-alias-settings-card-fill);\n}\n\n.dm-rowHead {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px 10px;\n  min-width: 0;\n}\n\n.dm-chip {\n  flex: none;\n  padding: 1px 6px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: var(--dsw-radius-xs);\n  font-size: 11px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-rowTarget {\n  font-size: 14px;\n  line-height: 22px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-primary);\n  overflow-wrap: anywhere;\n}\n\n.dm-meta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 4px 8px;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dm-mono {\n  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);\n  font-size: 12px;\n  overflow-wrap: anywhere;\n}\n\n.dm-rowSummary {\n  margin: 0;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-label-secondary);\n  overflow-wrap: anywhere;\n}\n\n.dm-rowActions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.dm-confirm {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px 12px;\n  padding: 8px 10px;\n  border: 0.5px solid var(--dsw-alias-state-error-primary);\n  border-radius: var(--dsw-radius-md);\n  background: var(--dsw-alias-bg-layer-1);\n}\n\n.dm-confirmText {\n  flex: 1 1 220px;\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-detail {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding-top: 10px;\n  border-top: 0.5px solid var(--dsw-alias-border-l2);\n  min-width: 0;\n}\n\n.dm-detailHead {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px 10px;\n}\n\n.dm-state {\n  flex: none;\n  padding: 1px 6px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: var(--dsw-radius-xs);\n  font-size: 11px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-stateWarn {\n  border-color: var(--dsw-alias-state-warn-primary);\n  color: var(--dsw-alias-state-warn-label);\n}\n\n.dm-stateError {\n  border-color: var(--dsw-alias-state-error-primary);\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.dm-diff {\n  display: flex;\n  flex-direction: column;\n  max-height: 360px;\n  overflow: auto;\n  border: 0.5px solid var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-md);\n  background: var(--dsw-alias-bg-layer-1);\n  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.dm-diffLine {\n  display: flex;\n  min-width: 0;\n  padding: 0 8px;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}\n\n.dm-diffSame {\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dm-diffAdd {\n  background: var(--dsw-alias-file-diff-added-bg);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-diffRemove {\n  background: var(--dsw-alias-file-diff-deleted-bg);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dm-diffPrefix {\n  flex: none;\n  width: 1.4ch;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dm-diffAdd .dm-diffPrefix {\n  color: var(--dsw-alias-file-diff-added-marker);\n}\n\n.dm-diffRemove .dm-diffPrefix {\n  color: var(--dsw-alias-file-diff-deleted-marker);\n}\n\n.dm-file {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  min-width: 0;\n}\n\n.dm-filePath {\n  margin: 0;\n  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-secondary);\n  overflow-wrap: anywhere;\n}\n\n.dm-empty {\n  margin: 0;\n  padding: 18px 0;\n  text-align: center;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dm-sharedNotice {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-state-warn-label);\n}\n\n.dm-sr {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  overflow: hidden;\n  clip: rect(0 0 0 0);\n  white-space: nowrap;\n}\n\n.dm-toast {\n  position: fixed;\n  right: 24px;\n  bottom: 24px;\n  z-index: 40;\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  max-width: min(380px, calc(100vw - 32px));\n  padding: 12px 14px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: var(--dsw-radius-lg);\n  background: var(--dsw-alias-toast-bg);\n  color: var(--dsw-alias-toast-label);\n  box-shadow: var(--dsw-elevation-prominent);\n  font-size: 13px;\n  line-height: 20px;\n}\n\n.dm-toastBody {\n  flex: 1;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.dm-toastLine {\n  margin: 0;\n  overflow-wrap: anywhere;\n}\n\n.dm-toastClose {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 22px;\n  height: 22px;\n  margin: -2px -4px 0 0;\n  padding: 0;\n  border: none;\n  border-radius: var(--dsw-radius-sm);\n  background: transparent;\n  color: var(--dsw-alias-toast-label);\n  font: inherit;\n  font-size: 16px;\n  line-height: 20px;\n  cursor: pointer;\n}\n\n.dm-toastClose:hover {\n  background: var(--dsw-alias-interactive-bg-hover);\n}\n\n.dm-toastClose:focus-visible {\n  outline: 2px solid var(--dsw-alias-state-business-primary);\n  outline-offset: 1px;\n}\n\n@media (max-width: 640px) {\n  .dm-layout {\n    grid-template-columns: minmax(0, 1fr);\n    gap: 12px;\n  }\n\n  .dm-tabs {\n    flex-direction: row;\n    overflow-x: auto;\n    padding-bottom: 2px;\n    scrollbar-width: none;\n  }\n\n  .dm-tabs::-webkit-scrollbar {\n    display: none;\n  }\n\n  .dm-tab {\n    width: auto;\n    flex: 0 0 auto;\n    min-width: 104px;\n  }\n\n  .dm-kvRow {\n    grid-template-columns: minmax(0, 1fr);\n    gap: 0;\n  }\n\n  .dm-toast {\n    right: 16px;\n    bottom: 16px;\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .dm-usageFill,\n  .dm-switch,\n  .dm-switchThumb {\n    transition: none;\n  }\n}\n";
    
    // src/client/index.jsx
    var NS = "settings.memory";
    var inject = ["slots", "locale", "configForms"];
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries), "dsh-memory: dictionaries");
      ctx.effect(() => {
        if (typeof document === "undefined") return void 0;
        const element = document.createElement("style");
        element.setAttribute("data-dsh-memory", "");
        element.textContent = styles_default;
        document.head.appendChild(element);
        return () => {
          element.remove();
        };
      }, "dsh-memory: styles");
      const t = ctx.locale.bind(NS);
      const form = ctx.configForms.get("dsh-memory");
      const api = createMemoryApi();
      ctx.effect(() => () => {
        api.dispose();
      }, "dsh-memory: requests");
      ctx.slots.inject("settings.section", () => ctx.slots.register({
        name: "settings.section",
        id: "memory",
        order: 40,
        label: () => t("nav"),
        locale: NS,
        inject: () => ({ t, api, form })
      }, MemorySection));
      ctx.slots.inject("shell.overlay", () => ctx.slots.register({
        name: "shell.overlay",
        id: "memory.toast",
        order: 30,
        inject: () => ({ t, api })
      }, MemoryToast));
    }
    return module.exports;
  },
});
