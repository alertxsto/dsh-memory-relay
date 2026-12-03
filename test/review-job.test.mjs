import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, EMPTY_REVISION } from '../lib/core/store.js';
import { defaults } from '../lib/config.js';
import { createReview } from '../lib/host/review/index.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function analysis(memory, candidates = []) {
  return JSON.stringify({ memory, skill_candidates: candidates, summary: 'synthetic' });
}
function chunkStream(text) {
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  })();
}

async function harness(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-review-'));
  await chmod(root, 0o700);
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { ...defaults, enabled: true, reviewEnabled: true, reviewProvider: 'fake', reviewModel: 'fixture',
    reviewMaxTranscriptChars: 24000, reviewMinChars: 20, reviewMode: 'manual', ...overrides };
  const store = new FileStore(root, () => ({ enabled: true, limit: 3200, scan: true }));
  const staged = [];
  const pending = { stageMemory: async proposal => { staged.push(proposal); } };
  const logs = [];
  const warnings = [];
  const calls = [];
  const llm = { stream(options) { calls.push(options); return chunkStream(typeof options.__text === 'string' ? options.__text : '{}'); } };
  const session = { id: 'live-session', firstLiveSeq: 0, header: {} };
  const agents = { get: id => (id === session.id ? { session } : undefined) };
  const ctx = {
    get: name => (name === 'llm' ? llm : name === 'agents' ? agents : undefined),
    logger: { debug() {}, warn(message) { warnings.push(message); } },
  };
  const notifications = { async append(record) { logs.push(record); }, async publish() {} };
  const review = createReview({ ctx, store, pending, notifications, getConfig: () => config, skills: null });
  t.after(() => review.dispose());
  function emit(turn, human, assistant, reason = 'completed', seq = 1) {
    review.onEvent(session, { seq: seq++, type: 'turn/start', data: { turn } });
    if (human !== undefined) review.onEvent(session, { seq: seq++, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: human }] } } });
    if (assistant !== undefined) review.onEvent(session, { seq: seq++, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: assistant }] } } });
    review.onEvent(session, { seq: seq++, type: 'turn/end', data: { turn, reason: { kind: reason } } });
  }
  async function settled() {
    for (let i = 0; i < 200; i++) { if (logs.length) return logs.at(-1); await wait(5); }
    throw new Error('review job never settled');
  }
  return { root, config, store, staged, logs, warnings, calls, review, session, emit, settled, llm };
}

async function runAnalysis(h, text) {
  h.llm.stream = options => { h.calls.push(options); return chunkStream(text); };
  await h.review.runNow(h.session.id);
  return h.settled();
}

test('review applies an add-only batch and records durable counts without free text', async (t) => {
  const h = await harness(t);
  await h.store.commit('memory', 'Existing synthetic entry.', EMPTY_REVISION);
  h.emit(1, 'Synthetic human evidence: the build uses pnpm for this repository.', 'Assistant summary '.repeat(10));
  const record = await runAnalysis(h, analysis([{ target: 'memory', action: 'add', content: 'Build uses pnpm.' }]));
  assert.equal(record.status, 'ok');
  assert.deepEqual(record.applied, { memoryAdded: 1 });
  assert.deepEqual(record.staged, {});
  assert.equal(record.model.provider, 'fake');
  assert.match(await readFile(join(h.root, 'MEMORY.md'), 'utf8'), /Build uses pnpm\./);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].purpose, 'memory-review');
  assert.equal(h.calls[0].messages[0].content[0].type, 'text');
});

test('route change aborts active work and invalidates a queued turn even after reverting', async (t) => {
  const h = await harness(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  h.llm.stream = async function* (options) {
    h.calls.push(options);
    started.resolve(options.signal);
    await release.promise;
    yield* chunkStream(analysis([{ target: 'memory', action: 'add', content: 'Do not publish after cancellation.' }]));
  };
  h.emit(1, 'Synthetic evidence for the original explicitly selected review route.', undefined);
  await h.review.runNow();
  const signal = await started.promise;
  try {
    h.emit(2, 'Synthetic evidence admitted before the route change.', undefined, 'completed', 10);
    await h.review.runNow();
    h.config.reviewModel = 'changed';
    h.review.configChanged?.();
    h.config.reviewModel = 'fixture';
    h.review.configChanged?.();
    assert.equal(signal.aborted, true);
  } finally {
    release.resolve();
  }
  await h.settled();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 1);
  assert.equal(h.store.read('memory').text, '');
});

test('review omits an unadvertised reasoning effort and logs a stable warning', async (t) => {
  const h = await harness(t, { reviewReasoningEffort: 'unlisted' });
  h.llm.resolveModelInfo = async (provider, model) => {
    assert.deepEqual([provider, model], ['fake', 'fixture']);
    return { reasoning: { efforts: [{ id: 'supported' }] } };
  };
  h.emit(1, 'Synthetic human evidence for the reasoning override case.', undefined);
  await runAnalysis(h, analysis([]));
  assert.equal(h.calls.length, 1);
  assert.equal(Object.hasOwn(h.calls[0], 'reasoningEffort'), false);
  assert.match(h.warnings.join('\n'), /UNSUPPORTED_REASONING_EFFORT/);
  assert.doesNotMatch(h.warnings.join('\n'), /unlisted/);
});

test('review sends the exact reasoning effort advertised by the selected model', async (t) => {
  const h = await harness(t, { reviewReasoningEffort: 'supported' });
  h.llm.resolveModelInfo = async () => ({ reasoning: { efforts: [{ id: 'supported' }] } });
  h.emit(1, 'Synthetic human evidence for a supported reasoning override.', undefined);
  await runAnalysis(h, analysis([]));
  assert.equal(h.calls[0].reasoningEffort, 'supported');
  assert.deepEqual(h.warnings, []);
});

test('a rate-limited route delays later jobs up to ten minutes without replaying the failed job', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  const h = await harness(t);
  async function waitForSettled(count) {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (h.review.status().recent.length === count && !h.review.status().active) return;
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`expected ${count} settled jobs`);
  }
  h.llm.stream = options => {
    h.calls.push(options);
    if (h.calls.length !== 1) return chunkStream(analysis([]));
    return (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 45 * 60_000, message: 'fake provider limit',
      } } };
    })();
  };
  h.emit(1, 'Synthetic human evidence for the first review.', undefined);
  await h.review.runNow(h.session.id);
  await waitForSettled(1);
  assert.equal(h.logs[0].error, 'RATE_LIMIT');
  h.emit(2, 'Synthetic human evidence for the later review.', undefined);
  await h.review.runNow(h.session.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 1, 'paused route sent a second request');
  t.mock.timers.tick(599999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 1, 'paused route woke too early');
  t.mock.timers.tick(1);
  await waitForSettled(2);
  assert.deepEqual(h.logs.map(({ turn, status }) => [turn, status]), [[1, 'failed'], [2, 'skipped']]);
  assert.match(h.calls[1].messages[0].content[0].text, /later review/);
});

test('review stages corrections and never writes them before approval', async (t) => {
  const h = await harness(t);
  await h.store.commit('memory', 'Integration timeouts are 10 seconds.', EMPTY_REVISION);
  h.emit(1, 'Synthetic human evidence: integration timeouts changed to 30 seconds now.', 'Assistant notes '.repeat(12));
  const record = await runAnalysis(h, analysis([{ target: 'memory', action: 'patch', old_text: '10 seconds', content: '30 seconds' }]));
  assert.equal(record.status, 'ok');
  assert.deepEqual(record.staged, { memoryBatches: 1 });
  assert.deepEqual(record.applied, {});
  assert.equal(h.staged.length, 1);
  assert.equal(h.staged[0].source, 'review');
  assert.equal(h.staged[0].target, 'memory');
  assert.equal(await readFile(join(h.root, 'MEMORY.md'), 'utf8'), 'Integration timeouts are 10 seconds.\n');
});

test('turns without enough human evidence never reach the model and log a skip', async (t) => {
  const h = await harness(t, { reviewMinChars: 500 });
  h.emit(1, undefined, 'Only assistant text here '.repeat(10));
  h.emit(2, 'too short', undefined);
  await h.review.runNow(h.session.id);
  const record = await h.settled();
  assert.equal(h.calls.length, 0);
  assert.equal(record.status, 'skipped');
  assert.equal(record.summary, 'nothing durable');
  assert.equal(await readFile(join(h.root, 'MEMORY.md'), 'utf8').catch(() => null), null);
});

test('invalid model JSON is retried once with a correction, then fails without writing', async (t) => {
  const h = await harness(t);
  await h.store.commit('memory', 'Unchanged synthetic entry.', EMPTY_REVISION);
  h.emit(1, 'Synthetic human evidence that is long enough to be reviewed here.', 'Assistant '.repeat(10));
  const record = await runAnalysis(h, 'not json at all');
  assert.equal(h.calls.length, 2);
  assert.match(h.calls[1].messages[0].content[0].text, /<correction>/);
  assert.equal(record.status, 'failed');
  assert.match(record.error, /^[A-Z_]+$/);
  assert.equal(await readFile(join(h.root, 'MEMORY.md'), 'utf8'), 'Unchanged synthetic entry.\n');
});

test('review stays off by default and skips when nothing is durable', async (t) => {
  const off = await harness(t, { reviewEnabled: false });
  off.emit(1, 'Synthetic evidence that should never reach a model at all.', undefined);
  await assert.rejects(off.review.runNow(off.session.id), { code: 'memory/review-disabled' });
  assert.equal(off.calls.length, 0);
  const h = await harness(t);
  h.emit(1, 'Synthetic human evidence for a turn with no durable outcome.', 'Assistant '.repeat(10));
  const record = await runAnalysis(h, analysis([]));
  assert.equal(record.status, 'skipped');
  assert.equal(await readFile(join(h.root, 'MEMORY.md'), 'utf8').catch(() => null), null);
});