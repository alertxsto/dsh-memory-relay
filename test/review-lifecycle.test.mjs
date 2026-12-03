import test from 'node:test';
import assert from 'node:assert/strict';
import { createReview, failureCode } from '../lib/host/review/index.js';
import { defaults } from '../lib/config.js';

function harness(over = {}) {
  const config = { ...defaults, enabled: true, reviewEnabled: true, reviewProvider: 'fake', reviewModel: 'fixture', ...over };
  const live = new Set();
  const agents = { get: (id) => { const session = [...live].find(item => item.id === id); return session ? { session } : undefined; } };
  const ctx = {
    get: name => (name === 'agents' ? agents : undefined),
    logger: { debug() {}, warn() {} },
  };
  const store = { read() { throw Object.assign(new Error('disabled'), { code: 'memory/disabled' }); } };
  const review = createReview({ ctx, store, pending: null, notifications: null, getConfig: () => config, skills: null });
  return { config, review, live: (...sessions) => { for (const session of sessions) live.add(session); return sessions; } };
}

test('review is inert until explicitly enabled and refuses without an eligible turn', async () => {
  const closed = harness({ reviewEnabled: false });
  assert.deepEqual(closed.review.status().eligible, []);
  assert.equal(closed.review.status().enabled, false);
  await assert.rejects(closed.review.runNow(), { code: 'memory/review-disabled' });
  const open = harness();
  assert.equal(open.review.status().enabled, true);
  await assert.rejects(open.review.runNow(), { code: 'memory/no-eligible-turn' });
  await assert.rejects(open.review.runNow('unknown-session'), { code: 'memory/no-eligible-turn' });
});

test('collector ignores foreign, seeded, subagent and non-completed boundaries', async () => {
  const { review, live } = harness();
  const session = { id: 's1', firstLiveSeq: 10, header: {} },
    subagent = { id: 's2', firstLiveSeq: 0, header: { origin: 'subagent' } },
    seeded = { id: 's3', firstLiveSeq: 0, header: { isSeeded: true } },
    forked = { id: 's4', firstLiveSeq: 0, header: { parentSession: 's1' } };
  live(session, subagent, seeded, forked);
  const turnStart = { seq: 11, type: 'turn/start', data: { turn: 1 } };
  const human = { seq: 12, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'human evidence here' }] } } };
  const synthetic = { seq: 13, type: 'user/message', data: { source: { kind: 'synthetic' }, message: { content: [{ type: 'text', text: 'not evidence' }] } } };
  const end = (kind) => ({ seq: 14, type: 'turn/end', data: { turn: 1, reason: { kind } } });
  for (const s of [subagent, seeded, forked]) { review.onEvent(s, turnStart); review.onEvent(s, human); review.onEvent(s, end('completed')); }
  review.onEvent(session, { ...turnStart, seq: 9 });
  review.onEvent(session, { ...human, seq: 9 });
  review.onEvent(session, { ...end('completed'), seq: 9 });
  review.onEvent(session, turnStart); review.onEvent(session, human); review.onEvent(session, synthetic); review.onEvent(session, end('interrupted'));
  assert.deepEqual(review.status().eligible, []);
  review.onEvent(session, { ...turnStart, data: { turn: 2 } }); review.onEvent(session, human); review.onEvent(session, { ...end('completed'), data: { turn: 2, reason: { kind: 'completed' } } });
  assert.deepEqual(review.status().eligible.map(e => e.turn), [2]);
  review.dispose();
});

test('manual admission is deduplicated and bounded by the global queue', async () => {
  const { review, live } = harness();
  const sessions = Array.from({ length: 10 }, (_, i) => ({ id: 's' + i, firstLiveSeq: 0, header: {} }));
  live(...sessions);
  for (const session of sessions) {
    review.onEvent(session, { seq: 1, type: 'turn/start', data: { turn: 1 } });
    review.onEvent(session, { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'evidence '.repeat(30) }] } } });
    review.onEvent(session, { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  }
  // The fake context has no llm, so queued jobs fail closed rather than calling out.
  let accepted = 0, full = 0;
  for (const session of sessions) {
    try { await review.runNow(session.id); accepted++; } catch (error) { if (error.code === 'memory/queue-full') full++; else throw error; }
  }
  assert.equal(accepted + full, sessions.length);
  for (const session of sessions) await assert.rejects(review.runNow(session.id), { code: 'memory/no-eligible-turn' });
  const status = review.status();
  assert.ok(status.recent.length > 0);
  for (const record of status.recent) {
    assert.match(record.error, /^[A-Z_]+$/);
    assert.ok(!JSON.stringify(record).includes('sk-live'));
  }
  review.dispose();
});

test('review status does not offer excluded or already admitted turns', async () => {
  const { config, review, live } = harness();
  const sessions = live({ id: 'first', firstLiveSeq: 0, header: {} }, { id: 'second', firstLiveSeq: 0, header: {} });
  for (const session of sessions) {
    review.onEvent(session, { seq: 1, type: 'turn/start', data: { turn: 1 } });
    review.onEvent(session, { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'Synthetic human evidence '.repeat(10) }] } } });
    review.onEvent(session, { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  }
  assert.equal(review.status().eligible.length, 2);
  config.reviewExcludedSessionIds = ['second'];
  assert.deepEqual(review.status().eligible.map(entry => entry.sessionId), ['first']);
  await review.runNow();
  assert.deepEqual(review.status().eligible, []);
  await assert.rejects(review.runNow('first'), { code: 'memory/no-eligible-turn' });
  review.dispose();
});

test('failure categories are stable short codes, never raw text', () => {
  assert.equal(failureCode(Object.assign(new Error('boom'), { code: 'RATE_LIMIT' })), 'RATE_LIMIT');
  assert.equal(failureCode(Object.assign(new Error('x'), { name: 'AbortError' })), 'TIMEOUT');
  assert.equal(failureCode(Object.assign(new Error('x'), { status: 429 })), 'RATE_LIMIT');
  assert.equal(failureCode(new Error('secret token sk-live')), 'REVIEW_FAILED');
});