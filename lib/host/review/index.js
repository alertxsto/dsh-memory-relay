/** Opt-in post-turn review: collect eligible turns, then run a bounded chain. */
import { createMemoryMutation } from '../mutations.js';
import { MemoryError } from '../../core/errors.js';
import { TARGETS } from '../../core/engine.js';
import { ANALYSIS_SYSTEM_PROMPT, buildAnalysisPayload, parseAnalysis, sanitizeCatalog } from './analyze.js';
import { AUTHOR_SYSTEM_PROMPT, buildAuthorPayload, parseAuthored } from './author.js';
import { buildDigest, createTurnCollector } from './digest.js';

const MAX_QUEUED_SESSIONS = 8;
const MAX_SESSION_BUFFERS = 32;
const RECENT_LIMIT = 10;
const RATE_LIMIT_DEFAULT_MS = 30_000;
const RATE_LIMIT_MAX_MS = 600_000;

const routeKey = ({ reviewProvider, reviewModel }) => JSON.stringify([reviewProvider, reviewModel]);
const failure = (code, message) => new MemoryError(code, message);

/** Stable failure category for logs; never provider text. */
export function failureCode(error) {
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return 'TIMEOUT';
  const domain = error?.code ?? error?.cause?.code;
  if (domain === 'HTTP_429') return 'RATE_LIMIT';
  if (typeof domain === 'string' && /^[a-z]+\/[a-z-]+$/.test(domain)) return domain.split('/')[1].toUpperCase().replace(/-/g, '_');
  if (typeof domain === 'string' && /^[A-Z_]{2,64}$/.test(domain)) return domain;
  if (error?.status === 401) return 'AUTH';
  if (error?.status === 429) return 'RATE_LIMIT';
  return 'REVIEW_FAILED';
}

export function createReview({ ctx, store, pending, notifications, getConfig, skills }) {
  const buffers = new Map();
  const admitted = new Map();
  const queued = new Map();
  const pausedUntil = new Map();
  const recent = [];
  let active = null;
  let disposed = false;
  let wake;
  let inFlight = null;
  let llmWarned = false;

  const debug = { seen: 0, notRoot: 0, excluded: 0, seq: 0, buffered: 0, collect: 0 };
  const config = () => getConfig();
  const enabled = () => { const current = config(); return current.enabled && current.reviewEnabled && !!current.reviewProvider && !!current.reviewModel; };

  function log(message) { try { ctx.logger.warn('dsh-memory review: ' + message); } catch { /* logging cannot fail work */ } }

  function isRootSession(session) {
    const header = session?.header;
    if (header === undefined || header === null) return false;
    if (header.origin === 'subagent') return false;
    if (header.parentSession !== undefined && header.parentSession !== null) return false;
    if (header.isSeeded === true) return false;
    if (header.delegationDepth !== undefined && header.delegationDepth !== 0) return false;
    return ctx.get('agents')?.get(session.id)?.session === session;
  }

  const excluded = sessionId => config().reviewExcludedSessionIds.includes(sessionId);

  function bufferFor(session) {
    let entry = buffers.get(session.id);
    if (entry) return entry;
    if (buffers.size >= MAX_SESSION_BUFFERS) {
      for (const [id] of buffers) { if (!queued.has(id) && active?.sessionId !== id) { buffers.delete(id); break; } }
      if (buffers.size >= MAX_SESSION_BUFFERS) return null;
    }
    const current = config();
    entry = {
      collector: createTurnCollector({ sessionId: session.id, firstLiveSeq: session.firstLiveSeq,
        limits: { maxTranscriptChars: current.reviewMaxTranscriptChars, minChars: current.reviewMinChars } }),
      latestTurn: null, latestAt: null,
    };
    buffers.set(session.id, entry);
    return entry;
  }

  function onEvent(session, event) {
    if (disposed || !enabled()) return;
    if (!isRootSession(session) || excluded(session.id)) return;
    if (!Number.isSafeInteger(event?.seq) || event.seq < session.firstLiveSeq) return;
    const entry = bufferFor(session);
    if (entry === null) return;
    const completedTurn = entry.collector.onEvent(event);
    if (completedTurn === undefined) return;
    entry.latestTurn = completedTurn;
    entry.latestAt = new Date().toISOString();
    const current = config();
    if (current.reviewMode !== 'automatic') return;
    const mark = admitted.get(session.id);
    if (mark !== undefined && entry.latestTurn <= mark) return;
    if (mark !== undefined && entry.latestTurn - mark < current.reviewCooldownTurns) return;
    if (queued.size >= MAX_QUEUED_SESSIONS && !queued.has(session.id)) return;
    admitted.set(session.id, entry.latestTurn);
    queued.set(session.id, { sessionId: session.id, turn: entry.latestTurn, route: routeKey(current) });
    schedule();
  }

  function routeDelay() {
    const now = Date.now();
    for (const [key, until] of pausedUntil) if (until <= now) pausedUntil.delete(key);
    const until = pausedUntil.get(routeKey(config()));
    return until === undefined ? 0 : until - now;
  }

  function schedule() {
    if (inFlight !== null) return;
    clearTimeout(wake);
    wake = undefined;
    if (queued.size === 0 || disposed || !enabled()) return;
    const wait = routeDelay();
    if (wait > 0) {
      wake = setTimeout(schedule, wait);
      wake.unref?.();
      return;
    }
    inFlight = Promise.resolve().then(runQueue).catch(() => {}).finally(() => { inFlight = null; schedule(); });
  }

  async function runQueue() {
    while (queued.size > 0 && !disposed && enabled() && routeDelay() === 0) {
      const [sessionId, job] = queued.entries().next().value;
      queued.delete(sessionId);
      if (!validJob(job)) continue;
      active = { ...job, controller: new AbortController() };
      try { await runJob(active); } catch { /* contained per job */ } finally { active = null; }
    }
  }

  function validJob(job) {
    return !disposed && enabled() && routeKey(config()) === job.route && !excluded(job.sessionId);
  }

  function configChanged() {
    for (const [id, job] of queued) if (!validJob(job)) queued.delete(id);
    if (active && !validJob(active)) active.controller.abort();
    schedule();
  }

  function digestFor(sessionId) {
    const entry = buffers.get(sessionId);
    if (!entry) return null;
    return buildDigest(entry.collector, { latest: false }).text;
  }

  function isEligible(sessionId, entry) {
    return entry !== undefined && entry.latestTurn !== null && !excluded(sessionId)
      && entry.latestTurn > (admitted.get(sessionId) ?? -Infinity);
  }

  async function callModel({ system, payload, maxTokens, signal, guard }) {
    guard();
    const current = config();
    const llm = ctx.get('llm');
    if (!llm) { if (!llmWarned) { llmWarned = true; log('llm unavailable'); } throw failure('memory/unavailable', 'Review model is unavailable.'); }
    if (!enabled()) throw failure('memory/review-disabled', 'Review is disabled.');
    const { reviewProvider: provider, reviewModel: model, reviewReasoningEffort: requested } = current;
    const key = routeKey(current);
    if (pausedUntil.get(key) > Date.now()) throw failure('memory/rate-limit', 'The review route is paused.');
    try {
      signal.throwIfAborted();
      let reasoningEffort;
      if (requested) {
        const info = await llm.resolveModelInfo(provider, model, signal);
        guard();
        const live = config();
        if (!enabled() || live.reviewProvider !== provider || live.reviewModel !== model || live.reviewReasoningEffort !== requested) {
          throw failure('memory/review-disabled', 'Review route or settings changed.');
        }
        if (info.reasoning?.efforts.some(effort => effort.id === requested)) reasoningEffort = requested;
        else log('UNSUPPORTED_REASONING_EFFORT');
      }
      const messages = [{ role: 'user', content: [{ type: 'text', text: payload }] }];
      const stream = llm.stream({ provider, model,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        system, messages, temperature: 0.2, maxTokens, purpose: 'memory-review', signal });
      let text = '';
      let finish;
      for await (const chunk of stream) {
        signal.throwIfAborted();
        if (chunk.type === 'text-delta') {
          text += chunk.text;
          if (Buffer.byteLength(text, 'utf8') > 256 * 1024) throw failure('memory/invalid-request', 'Review output too large.');
        } else if (chunk.type === 'finish') finish = chunk.reason;
      }
      guard();
      if (finish?.kind === 'error' && finish.failure) throw finish.failure;
      if (finish?.kind !== 'stop') throw failure('memory/incomplete', 'Review did not finish normally.');
      return text;
    } catch (error) {
      if (!disposed && failureCode(error) === 'RATE_LIMIT') {
        const hint = error.providerRetryAfterMs ?? error.cause?.providerRetryAfterMs;
        const wait = Number.isFinite(hint) && hint >= 0 ? Math.max(1000, Math.min(hint, RATE_LIMIT_MAX_MS)) : RATE_LIMIT_DEFAULT_MS;
        pausedUntil.set(key, Date.now() + wait);
      }
      throw error;
    }
  }

  async function runJob(job) {
    const started = Date.now();
    const currentConfig = config();
    const record = { ts: new Date(started).toISOString(), sessionId: job.sessionId, turn: job.turn, status: 'skipped',
      model: { provider: currentConfig.reviewProvider, model: currentConfig.reviewModel }, durationMs: 0,
      applied: {}, staged: {}, summary: '', error: null };
    const { controller } = job;
    const guard = () => {
      if (!validJob(job)) controller.abort();
      controller.signal.throwIfAborted();
    };
    const deadline = setTimeout(() => controller.abort(), currentConfig.reviewTimeoutMs);
    const counts = { applied: {}, staged: {} };
    const add = (bucket, key) => { bucket[key] = (bucket[key] ?? 0) + 1; };
    try {
      const digest = digestFor(job.sessionId);
      if (digest === null) { record.summary = 'nothing durable'; } else {
        const stores = {};
        const remaining = {};
        for (const target of TARGETS) {
          try { const snapshot = store.read(target);
            stores[target] = { enabled: true, usage: snapshot.usage, entries: snapshot.entries, revision: snapshot.revision };
            remaining[target] = Math.max(0, snapshot.usage.limit - snapshot.usage.chars);
          } catch { /* a disabled or unreadable store is omitted */ }
        }
        const scope = currentConfig.reviewSkillsEnabled && skills ? await skills.catalog(job.sessionId, controller.signal).catch(() => null) : null;
        const catalog = sanitizeCatalog(scope?.rows ?? []);
        const request = buildAnalysisPayload({ stores, limits: { remaining, staged: ['patch','remove','writeApproval'] }, catalog, digest });
        let parsed;
        const raw = await callModel({ system: ANALYSIS_SYSTEM_PROMPT, payload: request.payload,
          maxTokens: currentConfig.reviewMaxOutputTokens, signal: controller.signal, guard });
        try { parsed = parseAnalysis(raw); }
        catch {
          const retry = await callModel({ system: ANALYSIS_SYSTEM_PROMPT,
            payload: request.payload + '\n\n<correction>The previous reply was not the required JSON object. Return exactly one JSON object matching the contract.</correction>',
            maxTokens: currentConfig.reviewMaxOutputTokens, signal: controller.signal, guard });
          parsed = parseAnalysis(retry);
        }
        const mutate = createMemoryMutation({ store, getConfig: config, stage: pending ? proposal => pending.stageMemory(proposal) : undefined });
        const byTarget = new Map();
        for (const operation of parsed.memory) {
          if (request.excluded.includes(operation.target) || !stores[operation.target]) continue;
          const { target, action } = operation;
          const body = action === 'add' ? { action, content: operation.content }
            : action === 'patch' ? { action, old_text: operation.old_text, content: operation.content }
            : { action, old_text: operation.old_text };
          byTarget.set(target, [...(byTarget.get(target) ?? []), body]);
        }
        for (const [target, operations] of byTarget) {
          try {
            const result = await mutate(target, operations, { source: 'review', expectedRevision: stores[target].revision,
              sessionId: job.sessionId, signal: controller.signal, guard });
            if (result.staged) add(counts.staged, 'memoryBatches');
            else if (result.changed) add(counts.applied, 'memoryAdded');
          } catch (error) {
            if (error?.code === 'memory/conflict') add(counts.applied, 'conflicts');
            record.error = failureCode(error);
          }
        }
        if (scope && pending?.stageSkill && parsed.skill_candidates.length) {
          for (const candidate of parsed.skill_candidates.slice(0, 2)) {
            if (controller.signal.aborted || !config().reviewSkillsEnabled) break;
            try {
              const { action, name, goal } = candidate;
              const target = { action, name, originCwd: scope.cwd, sessionId: job.sessionId, signal: controller.signal };
              await skills.checkTarget(target);
              if (!config().reviewSkillsEnabled) break;
              const current = action === 'update' ? skills.read(name) : null;
              if (action === 'update' && (current === null || current.locked)) continue;
              const payload = buildAuthorPayload({ action, name, goal, current: current?.text ?? null, catalog, digest });
              const authored = parseAuthored(await callModel({ system: AUTHOR_SYSTEM_PROMPT, payload,
                maxTokens: currentConfig.reviewAuthorMaxOutputTokens, signal: controller.signal, guard }), action);
              await pending.stageSkill({ ...target, authored, before: current, guard() {
                guard();
                if (!config().reviewSkillsEnabled) throw failure('memory/review-disabled', 'Skill proposals are disabled.');
              } });
              add(counts.staged, candidate.action === 'create' ? 'skillCreates' : 'skillUpdates');
            } catch (error) {
              record.error = failureCode(error);
              if (record.error === 'RATE_LIMIT') break;
            }
          }
        }
        record.status = (counts.applied.conflicts || record.error) ? 'partial' : 'ok';
        if (!Object.keys(counts.applied).length && !Object.keys(counts.staged).length && !record.error) {
          record.status = 'skipped'; record.summary = 'nothing durable';
        }
      }
    } catch (error) {
      record.status = 'failed';
      record.error = failureCode(error);
    } finally {
      clearTimeout(deadline);
      record.durationMs = Date.now() - started;
      record.applied = counts.applied;
      record.staged = counts.staged;
    }
    try { await notifications?.append(record); } catch { /* logging never replays a commit */ }
    if (Object.keys(counts.applied).length || Object.keys(counts.staged).length) {
      try { await notifications?.publish({ applied: counts.applied, staged: counts.staged }); } catch { /* best effort */ }
    }
    recent.unshift(record);
    if (recent.length > RECENT_LIMIT) recent.pop();
    return record;
  }

  return {
    onEvent,
    configChanged,
    sessionDisposed(sessionId) {
      buffers.get(sessionId)?.collector.discard();
      buffers.delete(sessionId);
      queued.delete(sessionId);
      admitted.delete(sessionId);
      if (active?.sessionId === sessionId) active.controller.abort();
      schedule();
    },
    status() {
      const current = config();
      const eligible = [];
      for (const [sessionId, entry] of buffers) {
        if (isEligible(sessionId, entry)) eligible.push({ sessionId, turn: entry.latestTurn, at: entry.latestAt });
      }
      return { enabled: enabled(), available: enabled() && !!ctx.get('llm'), mode: current.reviewMode,
        model: { provider: current.reviewProvider, model: current.reviewModel },
        skillsEnabled: current.reviewSkillsEnabled, eligible, recent: [...recent], active: active !== null,
        };
    },
    async runNow(sessionId) {
      const current = config();
      if (!current.enabled || !current.reviewEnabled) throw failure('memory/review-disabled', 'Review is disabled.');
      if (!current.reviewProvider || !current.reviewModel) throw failure('memory/review-disabled', 'Review route is not configured.');
      let id = sessionId;
      if (id == null) {
        for (const [candidate, entry] of buffers) {
          if (isEligible(candidate, entry)) id = candidate;
        }
      }
      const entry = buffers.get(id);
      if (!isEligible(id, entry)) throw failure('memory/no-eligible-turn', 'No eligible live turn.');
      if (queued.size >= MAX_QUEUED_SESSIONS) throw failure('memory/queue-full', 'Review queue is full.');
      admitted.set(id, entry.latestTurn);
      queued.set(id, { sessionId: id, turn: entry.latestTurn, route: routeKey(current) });
      schedule();
    },
    dispose() {
      disposed = true;
      active?.controller.abort();
      clearTimeout(wake);
      pausedUntil.clear();
      for (const entry of buffers.values()) entry.collector.discard();
      buffers.clear();
      queued.clear();
      admitted.clear();
    },
  };
}