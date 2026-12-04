/**
 * Owner-only same-origin transport for the Memory settings surface.
 *
 * Every request carries same-origin credentials and no-store caching, is
 * bounded by a timeout, and accepts only JSON. Failures become a small,
 * stable category: response bodies are parsed only for the documented
 * `error.code`, and no body text is ever surfaced in the UI.
 */

const BASE = '/api/dsh-memory';
const TIMEOUT_MS = 10_000;
const MAX_JSON_BYTES = 512 * 1024;

/** A failed owner request reduced to a stable, display-safe category. */
export class ApiError extends Error {
  /**
   * @param {string} category - stable category used by the UI.
   * @param {{status?: number, code?: string|null}} [details] - HTTP status and documented code.
   */
  constructor(category, details = {}) {
    super(category);
    this.name = 'ApiError';
    this.category = category;
    this.status = details.status ?? 0;
    this.code = details.code ?? null;
  }
}

const CODE_CATEGORIES = Object.freeze({
  'memory/overflow': 'overflow',
  'memory/blocked': 'blocked',
  'memory/invalid-entry': 'invalid-entry',
  'memory/conflict': 'conflict',
  'skill/conflict': 'conflict',
  'memory/io': 'io',
  'memory/pending-not-found': 'not-found',
  'memory/invalid-request': 'invalid',
  'memory/invalid-config': 'invalid',
  'skill/invalid': 'invalid',
  'skill/blocked': 'blocked',
  'skill/too-large': 'too-large',
  'memory/too-large': 'too-large',
  'memory/queue-full': 'queue-full',
  'memory/review-disabled': 'review-disabled',
  'memory/no-eligible-turn': 'no-eligible-turn',
  'memory/already-applied': 'already-applied',
  'memory/unavailable': 'unavailable',
  'memory/disabled': 'disabled',
});

const STATUS_CATEGORIES = Object.freeze({
  400: 'invalid',
  401: 'unauthorized',
  403: 'disabled',
  404: 'not-found',
  409: 'conflict',
  413: 'too-large',
  422: 'overflow',
  429: 'queue-full',
  500: 'io',
  502: 'io',
  503: 'unavailable',
});

const ERROR_KEYS = Object.freeze({
  overflow: 'error.overflow',
  blocked: 'error.blocked',
  'invalid-entry': 'error.invalidEntry',
  conflict: 'error.conflict',
  io: 'error.io',
  'not-found': 'error.notFound',
  disabled: 'error.disabled',
  unavailable: 'error.unavailable',
  unauthorized: 'error.unauthorized',
  invalid: 'error.invalid',
  'invalid-response': 'error.invalidResponse',
  'too-large': 'error.tooLarge',
  'queue-full': 'error.queueFull',
  network: 'error.network',
  timeout: 'error.timeout',
  'review-disabled': 'error.reviewDisabled',
  'no-eligible-turn': 'error.noEligibleTurn',
  'already-applied': 'error.alreadyApplied',
  'form-refused': 'error.formRefused',
  unknown: 'error.unknown',
});

/**
 * @param {unknown} value - response error code.
 * @returns {string|null} a documented code, never arbitrary body text.
 */
function safeCode(value) {
  return typeof value === 'string' && Object.hasOwn(CODE_CATEGORIES, value) ? value : null;
}

/**
 * @param {number} status - HTTP status.
 * @param {string|null} code - documented error code when present.
 * @returns {string} stable display category.
 */
export function categoryForResponse(status, code) {
  if (code !== null) return CODE_CATEGORIES[code];
  return STATUS_CATEGORIES[status] ?? (status >= 500 ? 'io' : 'unknown');
}

/**
 * @param {string} code - store-level error code from the state route.
 * @returns {string|null} stable category, or null when unknown.
 */
export function categoryFromStoreCode(code) {
  return typeof code === 'string' && Object.hasOwn(CODE_CATEGORIES, code) ? CODE_CATEGORIES[code] : null;
}

/**
 * @param {(key: string, params?: Record<string, unknown>) => string} t - bound translate.
 * @param {string|null} category - stable category.
 * @returns {string} localized message; never raw response text.
 */
export function errorText(t, category) {
  if (category === 'blocked') return t('error.blocked', { reason: t('error.reason.scan') });
  return t(ERROR_KEYS[category] ?? 'error.unknown');
}

/** @param {unknown} value */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** @param {unknown} value */
function safeText(value) {
  return typeof value === 'string' ? value : '';
}

const validCount = (value) => Number.isSafeInteger(value) && value >= 0;
const reviewCode = (value) => typeof value === 'string' && /^(?:[A-Z][A-Z0-9_]*|[a-z]+(?:-[a-z]+)+)$/.test(value)
  && value.length <= 64 ? value : null;
const reviewJobId = (value) => typeof value === 'string' && /^[\w-]{1,128}$/.test(value) ? value : null;
const reviewRoute = (value) => value === 'session' || value === 'fixed' ? value : null;
const reviewCounts = (value) => isRecord(value)
  ? Object.fromEntries(Object.entries(value).filter(([, count]) => validCount(count)))
  : {};

/**
 * Read the response body as JSON only when the carrier labels it as JSON and
 * the declared size is bounded.
 * @param {Response} response
 * @returns {Promise<unknown|null>}
 */
async function readJsonBody(response) {
  const type = response.headers.get('content-type') ?? '';
  if (!type.toLowerCase().includes('application/json')) return null;
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_JSON_BYTES) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Create the transport and its owner-state snapshot store.
 */
export function createMemoryApi() {
  let snapshot = { status: 'loading', state: null, error: null, refreshing: false };
  const listeners = new Set();
  const controllers = new Set();
  let refreshInFlight = null;
  let refreshEpoch = -1;
  let mutationEpoch = 0;
  let disposed = false;

  /** @param {object} next */
  function publish(next) {
    if (disposed) return;
    snapshot = next;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A subscriber failure must not strand the rest of the surface.
      }
    }
  }

  /** @param {() => void} listener */
  function subscribe(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  /** @returns {object} stable snapshot reference until the next publish. */
  function getSnapshot() {
    return snapshot;
  }

  /**
   * @param {string} path - route path under /api/dsh-memory.
   * @param {{method?: string, json?: unknown, signal?: AbortSignal, timeoutMs?: number}} [options]
   */
  async function request(path, options = {}) {
    if (disposed) throw new ApiError('aborted');
    const { method = 'GET', json, signal, timeoutMs = TIMEOUT_MS } = options;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const relayAbort = () => controller.abort();
    if (signal !== undefined) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', relayAbort, { once: true });
    }
    controllers.add(controller);
    let response;
    try {
      response = await fetch(BASE + path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'follow',
        headers: {
          accept: 'application/json',
          ...(json === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: json === undefined ? undefined : JSON.stringify(json),
        signal: controller.signal,
      });
    } catch {
      if (signal?.aborted || disposed) throw new ApiError('aborted');
      if (timedOut) throw new ApiError('timeout');
      throw new ApiError('network');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', relayAbort);
      controllers.delete(controller);
    }
    let data = null;
    try {
      data = await readJsonBody(response);
    } catch {
      data = null;
    }
    if (signal?.aborted || disposed) throw new ApiError('aborted');
    if (!response.ok) {
      const code = isRecord(data) && isRecord(data.error) ? safeCode(data.error.code) : null;
      throw new ApiError(categoryForResponse(response.status, code), { status: response.status, code });
    }
    if (data === null) throw new ApiError('invalid-response', { status: response.status });
    return data;
  }

  /** @param {unknown} value */
  function normalizeStore(value, target) {
    if (!isRecord(value)) return null;
    const usage = isRecord(value.usage)
      && finiteNonNegative(value.usage.chars) && finiteNonNegative(value.usage.limit)
      ? {
        chars: value.usage.chars,
        limit: value.usage.limit,
        percent: finiteNonNegative(value.usage.percent) ? Math.floor(value.usage.percent) : 0,
      }
      : null;
    const error = isRecord(value.error) && typeof value.error.code === 'string'
      ? { code: value.error.code }
      : null;
    return {
      target,
      enabled: value.enabled === true,
      text: typeof value.text === 'string' ? value.text : null,
      revision: typeof value.revision === 'string' ? value.revision : null,
      usage,
      error,
    };
  }

  /** @param {unknown} value */
  function normalizePending(value) {
    if (!Array.isArray(value)) return [];
    return value
      .filter((item) => isRecord(item)
        && typeof item.id === 'string'
        && typeof item.kind === 'string'
        && typeof item.createdAt === 'string')
      .slice(0, 200)
      .map((item) => ({
        id: item.id,
        kind: item.kind,
        createdAt: item.createdAt,
        source: safeText(item.source),
        target: safeText(item.target),
        name: safeText(item.name),
        summary: safeText(item.summary),
      }));
  }

  /** @param {unknown} value */
  function normalizeReview(value) {
    const fallback = { enabled: false, available: false, availableReason: null, mode: null, model: null,
      route: null, eligible: [], recent: [], active: false, progress: null, debug: {} };
    if (!isRecord(value)) return fallback;
    const eligible = Array.isArray(value.eligible)
      ? value.eligible
        .filter((entry) => isRecord(entry) && typeof entry.sessionId === 'string' && Number.isSafeInteger(entry.turn))
        .slice(0, 32)
        .map((entry) => ({
          sessionId: entry.sessionId,
          turn: entry.turn,
          at: typeof entry.at === 'string' ? entry.at : null,
        }))
      : [];
    const recent = Array.isArray(value.recent)
      ? value.recent.filter(isRecord).slice(0, 10).map((entry) => ({
        ts: typeof entry.ts === 'string' ? entry.ts : null,
        sessionId: typeof entry.sessionId === 'string' ? entry.sessionId : null,
        turn: Number.isSafeInteger(entry.turn) ? entry.turn : null,
        status: typeof entry.status === 'string' ? entry.status : null,
        result: ['none', 'memory', 'skill', 'memory+skill'].includes(entry.result) ? entry.result : null,
        jobId: reviewJobId(entry.jobId),
        toolCalls: validCount(entry.toolCalls) ? entry.toolCalls : null,
        reason: reviewCode(entry.reason),
        route: reviewRoute(entry.route),
        model: isRecord(entry.model) ? {
          provider: safeText(entry.model.provider),
          model: safeText(entry.model.model),
        } : null,
        durationMs: finiteNonNegative(entry.durationMs) ? entry.durationMs : null,
        cacheReadTokens: Number.isSafeInteger(entry.cacheReadTokens) && entry.cacheReadTokens >= 0 ? entry.cacheReadTokens : 0,
        cacheMiss: entry.cacheMiss === true,
        applied: reviewCounts(entry.applied),
        staged: reviewCounts(entry.staged),
        error: reviewCode(entry.error),
      }))
      : [];
    let model = null;
    if (isRecord(value.model) && typeof value.model.provider === 'string' && typeof value.model.model === 'string') {
      model = { provider: value.model.provider, model: value.model.model };
    } else if (typeof value.model === 'string') {
      model = { provider: safeText(value.provider), model: value.model };
    } else if (typeof value.provider === 'string') {
      model = { provider: value.provider, model: '' };
    }
    const job = value.progress;
    const jobId = isRecord(job) ? reviewJobId(job.jobId) : null;
    const progress = jobId && typeof job.phase === 'string' && /^[a-z][a-z-]{0,31}$/.test(job.phase)
      && validCount(job.toolCalls) && validCount(job.budget)
      ? { jobId, phase: job.phase, toolCalls: job.toolCalls, budget: job.budget,
        startedAt: typeof job.startedAt === 'string' && Number.isFinite(Date.parse(job.startedAt)) ? job.startedAt : null }
      : null;
    const debug = {};
    if (isRecord(value.debug)) {
      for (const key of ['not-root', 'excluded', 'not-due', 'queue-full', 'no-human', 'route-changed']) {
        if (validCount(value.debug[key])) debug[key] = value.debug[key];
      }
    }
    return {
      enabled: value.enabled === true,
      available: value.available === true,
      availableReason: reviewCode(value.availableReason),
      route: reviewRoute(value.route),
      mode: value.mode === 'manual' || value.mode === 'automatic' ? value.mode : null,
      model,
      eligible,
      recent,
      active: value.active === true,
      progress,
      debug,
    };
  }

  /** @param {unknown} value */
  function normalizeState(value) {
    if (!isRecord(value)) return null;
    const stores = isRecord(value.stores) ? value.stores : {};
    return {
      available: value.available === true,
      root: typeof value.root === 'string' ? value.root : null,
      identity: typeof value.identity === 'string' ? value.identity : null,
      activation: {
        enabled: isRecord(value.activation) && value.activation.enabled === true,
        memoryEnabled: isRecord(value.activation) && value.activation.memoryEnabled === true,
        userEnabled: isRecord(value.activation) && value.activation.userEnabled === true,
        storageDir: isRecord(value.activation) ? safeText(value.activation.storageDir) : '',
      },
      stores: {
        user: normalizeStore(stores.user, 'user'),
        memory: normalizeStore(stores.memory, 'memory'),
      },
      pending: normalizePending(value.pending),
      review: normalizeReview(value.review),
      notify: value.notify === 'off' || value.notify === 'on' || value.notify === 'verbose' ? value.notify : 'on',
    };
  }

  /**
   * Load the owner snapshot.
   * @param {{silent?: boolean, afterMutation?: boolean}} [options]
   */
  function refresh(options = {}) {
    if (disposed) return Promise.resolve();
    if (options.afterMutation) mutationEpoch += 1;
    if (refreshInFlight !== null && refreshEpoch === mutationEpoch) return refreshInFlight;
    const silent = options.silent === true;
    if (snapshot.state === null) publish({ ...snapshot, status: 'loading', refreshing: true });
    else publish({ ...snapshot, refreshing: true, ...(silent ? {} : { error: null }) });
    const epoch = mutationEpoch;
    refreshEpoch = epoch;
    refreshInFlight = (async () => {
      try {
        const data = await request('/state');
        const state = normalizeState(data);
        if (state === null) throw new ApiError('invalid-response');
        // A write, approval, or review admission during this read makes the
        // payload stale. Never let it overwrite the fresher local snapshot:
        // discard it and read once more after the mutation settled.
        if (epoch !== mutationEpoch) return;
        publish({ status: 'ready', state, error: null, refreshing: false });
      } catch (error) {
        if (epoch !== mutationEpoch) return;
        const category = error instanceof ApiError ? error.category : 'unknown';
        if (category === 'aborted') {
          publish({ ...snapshot, refreshing: false });
          return;
        }
        publish({
          ...snapshot,
          status: snapshot.state === null ? 'error' : 'ready',
          error: category,
          refreshing: false,
        });
      } finally {
        if (epoch === refreshEpoch) refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  }

  /**
   * Commit one memory store with an explicit revision fence.
   * @param {'user'|'memory'} target
   * @param {string} text
   * @param {string} expectedRevision
   */
  async function write(target, text, expectedRevision) {
    const data = await request('/write', { method: 'POST', json: { target, text, expectedRevision } });
    const store = isRecord(data) ? normalizeStore(data.store, target) : null;
    if (store === null) throw new ApiError('invalid-response');
    mutationEpoch += 1;
    const state = snapshot.state;
    publish({
      ...snapshot,
      status: 'ready',
      error: null,
      state: state === null ? null : { ...state, stores: { ...state.stores, [target]: store } },
    });
    void refresh({ silent: true });
    return store;
  }

  /**
   * @param {string} id - pending record id.
   * @param {{signal?: AbortSignal}} [options]
   */
  async function pendingDetail(id, options = {}) {
    const data = await request('/pending-detail?id=' + encodeURIComponent(id), { signal: options.signal });
    if (!isRecord(data)) throw new ApiError('invalid-response');
    return data;
  }

  /**
   * @param {'approve'|'reject'} action
   * @param {string} id - pending record id.
   */
  async function decide(action, id) {
    // Invalidate only after the Host has accepted the mutation.
    const data = await request('/pending', { method: 'POST', json: { action, id } });
    await refresh({ silent: true, afterMutation: true });
    return data;
  }

  /**
   * @param {string} [sessionId] - newest eligible live turn when omitted.
   */
  async function runReview(sessionId) {
    const data = await request('/review', { method: 'POST', json: sessionId === undefined ? {} : { sessionId } });
    await refresh({ silent: true, afterMutation: true });
    return data;
  }

  /**
   * @param {number|null} since - high-water sequence; null reads the current one.
   */
  async function pollLast(since) {
    const query = since === null || since === undefined ? '' : '?since=' + encodeURIComponent(String(since));
    const data = await request('/last' + query);
    if (!isRecord(data)) throw new ApiError('invalid-response');
    return {
      identity: typeof data.identity === 'string' ? data.identity : null,
      mode: data.mode === 'off' || data.mode === 'on' || data.mode === 'verbose' ? data.mode : 'on',
      seq: Number.isSafeInteger(data.seq) && data.seq >= 0 ? data.seq : 0,
      event: data.event ?? null,
    };
  }

  function dispose() {
    disposed = true;
    for (const controller of controllers) {
      try {
        controller.abort();
      } catch {
        // Already settled.
      }
    }
    controllers.clear();
    listeners.clear();
  }

  return { subscribe, getSnapshot, refresh, write, pendingDetail, decide, runReview, pollLast, dispose };
}
