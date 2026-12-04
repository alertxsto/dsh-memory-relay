import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createMemoryApi } from '../src/client/api.js';
import { projectReview, rebaseConfigDraft, reviewConsentPlan, savedReviewRoute } from '../src/client/defaults.js';
import * as defaultsModule from '../src/client/defaults.js';
import { reviewTotals } from '../src/client/format.js';

const state = text => ({ available: true, stores: { memory: { enabled: true, text } } });

test('pending decision refresh starts after commit without waiting for a stale GET', async t => {
  const stale = Promise.withResolvers();
  const posted = Promise.withResolvers();
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (path, { method }) => {
    if (method === 'POST') return posted.promise;
    assert.match(path, /\/state$/);
    return ++reads === 1 ? stale.promise : Response.json(state('after'));
  });
  const api = createMemoryApi();
  t.after(() => api.dispose());
  const initial = api.refresh();
  const decision = api.decide('approve', 'synthetic');
  posted.resolve(Response.json({ applied: true }));
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 2);
    await decision;
    assert.equal(api.getSnapshot().state.stores.memory.text, 'after');
  } finally {
    stale.resolve(Response.json(state('before')));
    await Promise.all([initial, decision]);
  }
  assert.equal(api.getSnapshot().state.stores.memory.text, 'after');
});


test('draft keeps external changes to untouched fields and detects overlapping edits', () => {
  const edits = { limit: { from: 1000, value: 1200 } };
  assert.deepEqual(rebaseConfigDraft({ limit: 1000, approval: true }, edits), {
    draft: { limit: 1200, approval: true }, conflict: false,
  });
  assert.deepEqual(rebaseConfigDraft({ limit: 1100, approval: true }, edits), {
    draft: { limit: 1200, approval: true }, conflict: true,
  });
  assert.equal(rebaseConfigDraft({ limit: 1200 }, edits).conflict, false);
});

test('review presets keep legacy fixed routes and explicit manual mode', () => {
  assert.equal(projectReview({ reviewRoute: 'fixed', reviewRouteChosen: false }).reviewRoute, 'session');
  assert.equal(projectReview({}).reviewMode, 'automatic');
  assert.equal(projectReview({ reviewMode: 'manual' }).reviewMode, 'manual');
  assert.equal(projectReview({ reviewRoute: 'fixed', reviewRouteChosen: true }).reviewRoute, 'fixed');
  assert.equal(projectReview({ reviewProvider: 'p', reviewModel: 'm' }).reviewRoute, 'fixed');
});

test('saved review remains off until full-transcript consent is current', () => {
  const config = { reviewEnabled: true, reviewRoute: 'session', reviewRouteChosen: true };
  assert.equal(savedReviewRoute(config).reviewEnabled, false);
  assert.equal(savedReviewRoute({ ...config, reviewConsentVersion: 'digest-v1' }).reviewEnabled, false);
  assert.equal(savedReviewRoute({ ...config, reviewConsentVersion: 'full-transcript-v1' }).reviewEnabled, true);
});

test('review cache draft defaults to safe and offers warm only for the session route', () => {
  assert.equal(projectReview({}).reviewCache, 'safe');
  assert.equal(projectReview({ reviewCache: 'warm' }).reviewCache, 'warm');
  const session = defaultsModule.cacheChoices('session');
  const fixed = defaultsModule.cacheChoices('fixed');
  assert.deepEqual(session.map((choice) => choice.value), ['safe', 'warm']);
  assert.equal(session.find((choice) => choice.value === 'warm').disabled, false);
  assert.equal(fixed.find((choice) => choice.value === 'warm').disabled, true);
});

test('saved review admits each cache mode only with its own consent version', () => {
  const base = { reviewEnabled: true, reviewRoute: 'session', reviewRouteChosen: true, reviewCache: 'warm' };
  assert.equal(savedReviewRoute(base).reviewEnabled, false);
  assert.equal(savedReviewRoute({ ...base, reviewConsentVersion: 'full-transcript-v1' }).reviewEnabled, false);
  assert.equal(savedReviewRoute({ ...base, reviewConsentVersion: 'full-transcript-warm-v1' }).reviewEnabled, true);
  assert.equal(savedReviewRoute({ ...base, reviewCache: 'safe', reviewConsentVersion: 'full-transcript-warm-v1' }).reviewEnabled, false);
  assert.equal(savedReviewRoute({ ...base, reviewCache: 'safe', reviewConsentVersion: 'full-transcript-v1' }).reviewEnabled, true);
});

test('saved review mirrors host admission for warm on a fixed route', () => {
  const base = {
    reviewEnabled: true, reviewRoute: 'fixed', reviewRouteChosen: true, reviewProvider: 'p', reviewModel: 'm',
    reviewCache: 'warm', reviewConsentVersion: 'full-transcript-warm-v1',
  };
  assert.equal(savedReviewRoute(base).reviewEnabled, false, 'host reviewAdmitted refuses warm on fixed');
  assert.equal(savedReviewRoute({ ...base, reviewRoute: 'session' }).reviewEnabled, true);
  assert.equal(savedReviewRoute({ ...base, reviewRoute: 'session', reviewConsentVersion: 'full-transcript-v1' }).reviewEnabled, false,
    'a safe consent must not admit warm');
  assert.equal(savedReviewRoute({ ...base, reviewRoute: 'session', reviewCache: 'safe' }).reviewEnabled, false,
    'a warm consent must not admit safe');
});

test('a cache downgrade with review off persists the matching consent version', () => {
  const saved = { reviewEnabled: false, reviewRoute: 'session', reviewRouteChosen: true,
    reviewCache: 'warm', reviewConsentVersion: 'full-transcript-warm-v1' };
  const draft = { reviewEnabled: false, reviewRoute: 'session', reviewCache: 'safe',
    reviewProvider: '', reviewModel: '' };
  const plan = reviewConsentPlan(draft, saved);
  assert.equal(plan.version, 'full-transcript-v1');
  assert.equal(plan.needsConsent, false, 'reducing exposure must not demand a new consent prompt');
  assert.equal(plan.writeVersion, true, 'the stored version must match the new cache mode');
  const unchanged = reviewConsentPlan({ ...draft, reviewCache: 'warm', reviewConsentVersion: 'x' }, saved);
  assert.equal(unchanged.writeVersion, false);
  const enabling = reviewConsentPlan({ ...draft, reviewEnabled: true, reviewCache: 'warm' },
    { ...saved, reviewCache: 'safe', reviewConsentVersion: 'full-transcript-v1' });
  assert.equal(enabling.needsConsent, true, 'enabling warm still requires consent');
  assert.equal(enabling.writeVersion, true);
});

test('the dead safe-consent alias is gone', () => {
  assert.equal('REVIEW_CONSENT_VERSION' in defaultsModule, false);
  assert.equal(defaultsModule.REVIEW_CONSENT_SAFE, 'full-transcript-v1');
  assert.equal(defaultsModule.REVIEW_CONSENT_WARM, 'full-transcript-warm-v1');
});

test('release metadata and locales advertise the tidy version', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '1.0.3');
  const en = JSON.parse(await readFile(new URL('../locale/en.json', import.meta.url), 'utf8'));
  const zh = JSON.parse(await readFile(new URL('../locale/zh.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const key of ['review.cache', 'review.cache.safe', 'review.cache.safeHint', 'review.cache.warm',
    'review.cache.warmHint', 'review.cache.warmFixed', 'review.consent.warmCheckbox', 'review.consent.warmRequired',
    'review.privacy.warmTranscript', 'review.privacy.warmSecrets', 'review.privacy.warmPersisted']) {
    assert.equal(typeof en[key], 'string', key);
    assert.ok(en[key].length > 0, key);
    assert.equal(typeof zh[key], 'string', key);
    assert.ok(zh[key].length > 0, key);
  }
  assert.notEqual(en['review.consent.warmCheckbox'], en['review.consent.checkbox']);
});

test('review status refresh preserves safe progress and outcomes without exposing unexpected metadata', async t => {
  const progress = { jobId: 'review-123', phase: 'running', toolCalls: 0, budget: 8, startedAt: '2026-12-04T00:00:00.000Z' };
  let review = {
    enabled: true, available: true, active: true, route: 'session', mode: 'manual',
    progress: { ...progress, transcript: 'private' }, debug: { 'not-due': 9, excluded: -1, unexpected: 8 },
    recent: [{ status: 'ok', result: 'none', jobId: 'review-122', toolCalls: 1, reason: 'NO_SEED',
      staged: { memoryBatches: 2, conflicts: 4, skillUpdates: 0.5 } }],
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...state(''), review }));
  const api = createMemoryApi();
  t.after(() => api.dispose());
  await api.refresh();
  const current = api.getSnapshot().state.review;
  assert.deepEqual(current.progress, progress);
  assert.equal(current.route, 'session');
  assert.deepEqual(current.debug, { 'not-due': 9 });
  const [last] = current.recent;
  assert.deepEqual([last.result, last.jobId, last.toolCalls, last.reason], ['none', 'review-122', 1, 'NO_SEED']);
  assert.deepEqual(reviewTotals(last), { applied: 0, staged: 2 });

  review = { available: false, availableReason: 'SESSION_QUERY_UNAVAILABLE',
    progress: { ...progress, toolCalls: -1 }, recent: [{ result: 'unknown', reason: 'raw text' }] };
  await api.refresh();
  const unavailable = api.getSnapshot().state.review;
  assert.equal(unavailable.availableReason, 'SESSION_QUERY_UNAVAILABLE');
  assert.equal(unavailable.progress, null);
  assert.equal(unavailable.recent[0].result, null);
  assert.equal(unavailable.recent[0].reason, null);
});
test('review recent cache evidence survives normalization for the UI', async t => {
  const review = { enabled: true, available: true, recent: [
    { status: 'ok', result: 'none', jobId: 'review-hit', cacheReadTokens: 2048, cacheMiss: false },
    { status: 'ok', result: 'none', jobId: 'review-miss', cacheReadTokens: 0, cacheMiss: true },
    { status: 'ok', result: 'none', jobId: 'review-safe' },
  ] };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...state(''), review }));
  const api = createMemoryApi();
  t.after(() => api.dispose());
  await api.refresh();
  const recent = api.getSnapshot().state.review.recent;
  assert.deepEqual(recent.map(row => [row.cacheReadTokens, row.cacheMiss]), [[2048, false], [0, true], [0, false]]);
});

test('pending rows keep agent and review sources so each gets its own label', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ available: true, stores: {}, pending: [
    { id: 'a', kind: 'skill', createdAt: '2026-12-04T00:00:00.000Z', source: 'tool',
      name: 'agent-skill', summary: 'Proposed new skill agent-skill' },
    { id: 'b', kind: 'skill', createdAt: '2026-12-04T00:00:00.000Z', source: 'review',
      name: 'review-skill', summary: 'Proposed new skill review-skill' },
  ] }));
  const api = createMemoryApi();
  t.after(() => api.dispose());
  await api.refresh();
  assert.deepEqual(api.getSnapshot().state.pending.map(row => row.source), ['tool', 'review']);
  const en = JSON.parse(await readFile(new URL('../locale/en.json', import.meta.url), 'utf8'));
  const zh = JSON.parse(await readFile(new URL('../locale/zh.json', import.meta.url), 'utf8'));
  for (const locale of [en, zh]) {
    assert.equal(typeof locale['pending.source.tool'], 'string');
    assert.equal(typeof locale['pending.source.review'], 'string');
    assert.notEqual(locale['pending.source.tool'], locale['pending.source.review']);
  }
});
