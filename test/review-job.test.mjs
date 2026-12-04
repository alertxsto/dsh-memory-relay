import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { createReview, failureCode } from '../lib/host/review/index.js';
import { MemoryError } from '../lib/core/errors.js';
import { createPromptRenderer, SNAPSHOT_UNAVAILABLE } from '../lib/host/prompt.js';
import { createReviewSources } from '../lib/host/tool.js';
import { defaults } from '../lib/config.js';

function harness(t, overrides = {}, behavior = {}) {
  const config = { ...defaults, reviewEnabled: true, reviewConsentVersion: 'full-transcript-v1',
    reviewProvider: 'fixed-provider', reviewModel: 'fixed-model', ...overrides };
  const sessions = new Map();
  const created = [];
  const children = [];
  const selections = [];
  const prompt = { sections: [], suppressed: 0 };
  const setup = { register: [], restrict: [], guard: [] };
  const agents = {
    get: id => sessions.get(id),
    async create(options) {
      created.push(options);
      if (behavior.create) return behavior.create(options);
      const listeners = {};
      const state = { reason: { kind: 'completed' } };
      const prompts = [];
      const agent = { id: options.sessionId, session: { id: options.sessionId, append() {} },
        model: { select: value => selections.push(value) },
        phase: { kind: 'idle', lastTurn: state },
        prompts, followup(message) { prompts.push(message); },
        whenIdle: async () => {
          for (const usage of behavior.usage ?? []) {
            agent.emit(agent.session, { type: 'assistant/message', data: { usage } });
          }
          behavior.observe?.();
          return state;
        },
        cancel() {},
        emit(session, event) { for (const callback of listeners['session/event'] ?? []) callback(session, event); } };
      children.push(agent);
      await options.setup({ tools: {
        register: definition => setup.register.push(definition),
        restrict: filter => setup.restrict.push(filter),
        guard: callback => setup.guard.push(callback),
      }, systemPrompt: { section: section => prompt.sections.push(section), suppressRuntimeContext: () => { prompt.suppressed++; } },
      on(name, callback) { (listeners[name] ??= []).push(callback); } }, agent);
      return { agent, async dispose() {} };
    },
  };
  const review = createReview({ ctx: { get: key => key === 'agents' ? agents : key === 'llm' ? behavior.llm : undefined,
    logger: behavior.logger },
    sessionQuery: behavior.query ?? { async observeSession(id) {
      return { events: sessions.get(id).events, [Symbol.dispose]() {} };
    } },
    sources: behavior.sources,
    notifications: behavior.notifications,
    buildForkSeed: (events, boundary) => events.slice(0, boundary + 1), defineTool: definition => definition,
    store: { read() { throw new Error('disabled'); } }, getConfig: behavior.getConfig ?? (() => config) });
  t.after(() => review.dispose());

  function session(id, header = {}, route = {}) {
    const selection = route.selection ?? { provider: 'session-provider', model: 'session-model', reasoningEffort: 'high' };
    const options = route.options ?? { ...selection, maxTokens: 16000 };
    const config = route.headerConfig ?? { ...selection, maxTokens: 16000 };
    const parent = { session: { id, header, firstLiveSeq: 0, requestHeader: () => ({ config }) }, events: [], options,
      model: { current: () => parent.selection }, selection };
    parent.emit = (type, data) => {
      const event = { seq: parent.events.length, time: 0, type, data };
      parent.events.push(event);
      review.onEvent(parent.session, event);
    };
    parent.turn = (turn, { human = true, final = true, toolCalls = 0, reason = 'completed' } = {}) => {
      parent.emit('turn/start', { turn });
      if (human) parent.emit('user/message', { turn, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'halo' }] });
      for (let i = 0; i < toolCalls; i++) parent.emit('tool/call', { turn, arguments: '{}' });
      if (final) parent.emit('assistant/message', { turn, message: { content: [{ type: 'text', text: 'done' }] } });
      parent.emit('turn/end', { turn, reason: { kind: reason } });
    };
    sessions.set(id, parent);
    return parent;
  }
  return { config, review, session, created, children, selections, prompt, setup };
}

async function settle(review) {
  for (let i = 0; i < 10; i++) {
    await setImmediate();
    if (!review.status().active) return review.status().recent;
  }
  assert.fail('review did not settle');
}

test('automatic cadence counts short completed human turns and joins due tools at the same boundary', async t => {
  const { review, session, created } = harness(t, { reviewMode:'automatic', reviewSkillsEnabled:true },
    { create: async () => { throw new Error('simulated create failure'); } });
  const parent = session('parent');
  for (let i = 1; i <= 9; i++) parent.turn(i, { toolCalls:1 });
  assert.deepEqual(await settle(review), []);
  parent.turn(10, { toolCalls:1 });
  const [record] = await settle(review);
  assert.equal(created.length, 1);
  assert.equal(record.error, 'CREATE_FAILED');
  assert.equal(created[0].seed.filter(event => event.type === 'tool/call').length, 10);
  assert.equal(created[0].seed.at(-1).type, 'turn/end');
});

test('manual route pins the session model and ignores a still-open parent turn', async t => {
  const { review, session, created, selections } = harness(t, { reviewRoute:'session' });
  const parent = session('parent');
  parent.turn(1);
  await review.runNow('parent');
  parent.emit('turn/start', { turn:2 });
  await settle(review);
  assert.deepEqual(selections.map(({ provider, model }) => ({ provider, model })), [{ provider:'session-provider', model:'session-model' }]);
  assert.equal(created[0].seed.at(-1).data.turn, 1);
  assert.equal(created[0].meta.parentSession, 'parent');
});

test('route change aborts a pending create and keeps cadence due', async t => {
  const { review, config, session, created } = harness(t, { reviewMode:'automatic', reviewMemoryNudgeTurns:1 },
    { create: () => new Promise(() => {}) });
  const parent = session('parent');
  parent.turn(1);
  await setImmediate();
  assert.equal(created.length, 1);
  config.reviewModel = 'replacement';
  review.configChanged();
  assert.equal((await settle(review))[0].reason, 'ROUTE_CHANGED');
  parent.turn(2);
  await setImmediate();
  assert.equal(created[1].agentOptions.model, 'replacement');
  assert.equal(review.status().debug['route-changed'], 1);
});

test('a cache-mode change cancels a queued warm job before it runs', async t => {
  const { review, config, session, created } = harness(t, { reviewMode:'automatic', reviewMemoryNudgeTurns:1,
    reviewRoute:'session', reviewCache:'warm', reviewConsentVersion:'full-transcript-warm-v1' });
  session('parent').turn(1);
  config.reviewCache = 'safe';
  config.reviewConsentVersion = 'full-transcript-v1';
  review.configChanged();
  assert.deepEqual(await settle(review), [], 'the queued job is dropped without a run');
  assert.equal(created.length, 0, 'a job admitted warm must not run under safe');
});

test('a cache-mode change aborts an in-flight warm job', async t => {
  const { review, config, session, created } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' }, { create: () => new Promise(() => {}) });
  session('parent').turn(1);
  await review.runNow('parent');
  await setImmediate();
  assert.equal(created.length, 1);
  config.reviewCache = 'safe';
  config.reviewConsentVersion = 'full-transcript-v1';
  review.configChanged();
  const [record] = await settle(review);
  assert.equal(record.reason, 'CANCELLED');
  assert.equal(review.status().active, false);
});

test('a config read failure before the run body settles instead of escaping drain', async t => {
  let armed = false;
  let armedCalls = 0;
  const h = harness(t, { reviewMode:'automatic', reviewMemoryNudgeTurns:1 }, {
    getConfig: () => {
      if (armed && ++armedCalls === 2) throw new MemoryError('memory/invalid-config', 'Synthetic config failure.');
      return h.config;
    },
  });
  const parent = h.session('parent');
  parent.turn(1);
  armed = true;
  const records = await settle(h.review);
  assert.equal(records.length, 1, 'the failed run must still settle a record');
  assert.equal(records[0].error, 'INVALID_CONFIG');
  assert.equal(records[0].status, 'failed');
  assert.equal(h.created.length, 0, 'a config failure must not retry or create a child');
  assert.equal(h.review.status().active, false);
});

test('seed too large spends the due cadence without creating a child', async t => {
  const { review, session, created } = harness(t, { reviewMode:'automatic', reviewMemoryNudgeTurns:2, reviewMaxSeedBytes:1 });
  const parent = session('parent');
  parent.turn(1); parent.turn(2);
  assert.equal((await settle(review))[0].reason, 'SEED_TOO_LARGE');
  parent.turn(3);
  assert.equal((await settle(review)).length, 1);
  assert.equal(created.length, 0);
});

test('a creation deadline releases the slot even when create ignores its signal', async t => {
  const { review, session } = harness(t, { reviewTimeoutMs:10 }, { create: () => new Promise(() => {}) });
  session('parent').turn(1);
  await review.runNow('parent');
  await setTimeout(20);
  const [record] = await settle(review);
  assert.equal(record.error, 'TIMEOUT');
  assert.equal(review.status().active, false);
});

test('only a consented, live root with human input and a finished response is eligible', async t => {
  const { review, config, session } = harness(t, { reviewConsentVersion:'' });
  const parent = session('parent');
  parent.turn(1);
  assert.equal(review.status().enabled, false);
  await assert.rejects(review.runNow('parent'), { code:'memory/review-disabled' });
  config.reviewConsentVersion = 'full-transcript-v1';
  session('child', { origin:'subagent' }).turn(1);
  parent.turn(2, { human:false });
  parent.turn(3, { final:false });
  parent.turn(4, { reason:'aborted' });
  assert.deepEqual(review.status().eligible, []);
  parent.turn(5);
  assert.deepEqual(review.status().eligible.map(entry => entry.turn), [5]);
  config.reviewExcludedSessionIds = ['parent'];
  review.configChanged();
  assert.deepEqual(review.status().eligible, []);
});

test('manual queue rejects the ninth pending session without hiding its eligible turn', async t => {
  const { review, session } = harness(t, {}, { create: () => new Promise(() => {}) });
  for (let i = 0; i <= 9; i++) session('s' + i).turn(1);
  await review.runNow('s0');
  for (let i = 1; i <= 8; i++) await review.runNow('s' + i);
  await assert.rejects(review.runNow('s9'), { code:'memory/queue-full' });
  assert.deepEqual(review.status().eligible.map(entry => entry.sessionId), ['s9']);
});

test('failure categories never emit raw provider text', () => {
  assert.equal(failureCode({ status: 429 }), 'RATE_LIMIT');
  assert.equal(failureCode({ code: 'memory/conflict' }), 'CONFLICT');
  assert.equal(failureCode(new Error('secret token sk-live')), 'REVIEW_FAILED');
});

test('warm setup adopts the parent frozen memory block and keeps the parent prompt surface', async t => {
  const { review, session, created, children, prompt, setup } = harness(t, { reviewRoute:'session',
    reviewCache:'warm', reviewConsentVersion:'full-transcript-warm-v1' });
  const parent = session('parent');
  parent.emit('turn/start', { turn:1 });
  parent.emit('user/message', { turn:1, role:'user', source:{ kind:'user' }, content:[{ type:'text', text:'halo' }] });
  parent.emit('tool/call', { turn:1, name:'lookup', arguments:'{"password":"short"}' });
  parent.emit('assistant/message', { turn:1, message:{ content:[{ type:'text', text:'done' }] } });
  parent.emit('turn/end', { turn:1, reason:{ kind:'completed' } });
  let reads = 0;
  const render = createPromptRenderer({ read(target) {
    reads++;
    return { entries: [target + ' parent note'], usage:{ chars:10, limit:400, percent:2 } };
  } }, ['memory','user']);
  const frozen = render(parent);
  assert.match(frozen, /memory parent note/);
  await review.runNow('parent');
  await settle(review);
  assert.equal(children.length, 1);
  assert.equal(prompt.suppressed, 0, 'warm must not suppress the runtime context');
  assert.deepEqual(prompt.sections, [], 'warm must not add the review system section');
  assert.equal(render(children[0]), frozen, 'the child must reuse the parent frozen block');
  assert.equal(reads, 2, 'adoption must not re-render the store');
  assert.ok(JSON.stringify(created[0].seed).includes('short'), 'warm seed must stay literal');
  assert.deepEqual(setup.register, [], 'warm must not register a scoped memory or skill tool');
  assert.deepEqual(setup.restrict, [], 'warm must not restrict the parent tool surface');
  assert.equal(setup.guard.length, 1, 'warm must gate dispatch through exactly one guard');
});

test('warm setup warns once when the parent has no frozen prompt block', async t => {
  const warnings = [];
  const { review, session } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' }, { logger: { warn: message => warnings.push(message) } });
  session('parent').turn(1);
  await review.runNow('parent');
  await settle(review);
  assert.deepEqual(warnings, [SNAPSHOT_UNAVAILABLE]);
});

test('warm child adopts the session route and the parent output budget', async t => {
  const { review, session, created, selections } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' });
  session('parent').turn(1);
  await review.runNow('parent');
  const [record] = await settle(review);
  assert.deepEqual(created[0].agentOptions, { provider:'session-provider', model:'session-model',
    reasoningEffort:'high', maxTokens:16000 });
  assert.deepEqual(selections, [{ provider:'session-provider', model:'session-model', reasoningEffort:'high' }]);
  assert.deepEqual(record.model, { provider:'session-provider', model:'session-model' });
  assert.equal(record.status, 'ok');
});

test('warm child follows the recorded session route instead of default agent options', async t => {
  const { review, session, created, selections } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' });
  session('parent', {}, {
    selection: { provider:'recorded-provider', model:'recorded-model', reasoningEffort:'high' },
    options: { provider:'default-provider', model:'default-model', reasoningEffort:'low', maxTokens:999 },
    headerConfig: { provider:'recorded-provider', model:'recorded-model', reasoningEffort:'high', maxTokens:4242 },
  }).turn(1);
  await review.runNow('parent');
  const [record] = await settle(review);
  assert.deepEqual(created[0].agentOptions, { provider:'recorded-provider', model:'recorded-model',
    reasoningEffort:'high', maxTokens:4242 });
  assert.deepEqual(selections, [{ provider:'recorded-provider', model:'recorded-model', reasoningEffort:'high' }]);
  assert.deepEqual(record.model, { provider:'recorded-provider', model:'recorded-model' });
});

test('warm child omits maxTokens when the parent request and options have none', async t => {
  const { review, session, created } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' });
  session('parent', {}, {
    options: { provider:'session-provider', model:'session-model', reasoningEffort:'high' },
    headerConfig: { provider:'session-provider', model:'session-model', reasoningEffort:'high' },
  }).turn(1);
  await review.runNow('parent');
  await settle(review);
  assert.deepEqual(created[0].agentOptions, { provider:'session-provider', model:'session-model', reasoningEffort:'high' });
});

test('safe child keeps the configured route and output budget', async t => {
  const { review, session, created } = harness(t, { reviewMaxOutputTokens:1234 });
  session('parent').turn(1);
  await review.runNow('parent');
  await settle(review);
  assert.deepEqual(created[0].agentOptions, { provider:'fixed-provider', model:'fixed-model', maxTokens:1234 });
});

test('a warm cache hit records its cache read tokens without retrying', async t => {
  const notifications = { records: [], async append(record) { this.records.push(record); }, async publish() {} };
  const { review, session, created } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' }, {
    notifications,
    usage: [{ inputTokens: 9, outputTokens: 4, cacheReadTokens: 77, cacheWriteTokens: 0 }],
  });
  session('parent').turn(1);
  await review.runNow('parent');
  const [record] = await settle(review);
  assert.equal(created.length, 1, 'a cache hit must not spawn an extra provider call');
  assert.equal(record.cacheReadTokens, 77);
  assert.equal(record.cacheMiss, false);
  assert.equal(record.status, 'ok');
  assert.equal(notifications.records.length, 1);
  assert.equal(notifications.records[0].cacheReadTokens, 77);
  assert.equal(notifications.records[0].cacheMiss, false);
});

test('a warm cache miss settles with cacheMiss true and never retries or falls back', async t => {
  const notifications = { records: [], async append(record) { this.records.push(record); }, async publish() {} };
  const warnings = [];
  const { review, session, created } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' }, {
    notifications,
    usage: [{ inputTokens: 9, outputTokens: 4 }],
    logger: { warn: message => warnings.push(message) },
  });
  session('parent').turn(1);
  await review.runNow('parent');
  const [record] = await settle(review);
  assert.equal(created.length, 1, 'a cache miss must not retry the provider');
  assert.equal(record.cacheReadTokens, 0);
  assert.equal(record.cacheMiss, true);
  assert.equal(record.status, 'ok', 'a cache miss is not a review failure');
  assert.equal(record.error, null);
  assert.equal(notifications.records[0].cacheMiss, true);
  assert.deepEqual(warnings, [SNAPSHOT_UNAVAILABLE,
    `dsh-memory review: CACHE_MISS job=${record.jobId} session=parent turn=1`]);
});

test('a warm run records the first child request so later cache reads cannot hide a miss', async t => {
  const notifications = { records: [], async append(record) { this.records.push(record); }, async publish() {} };
  const { review, session, created } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' }, {
    notifications,
    usage: [{ inputTokens: 9, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 900 },
      { inputTokens: 9, outputTokens: 4, cacheReadTokens: 800, cacheWriteTokens: 0 }],
  });
  session('parent').turn(1);
  await review.runNow('parent');
  const [record] = await settle(review);
  assert.equal(created.length, 1, 'the whole review stays a single child');
  assert.equal(record.cacheReadTokens, 0, 'a later step reading earlier writes is not a parent-prefix hit');
  assert.equal(record.cacheMiss, true);
  assert.equal(record.status, 'ok');
  assert.equal(notifications.records[0].cacheMiss, true);
});

test('a warm run that never issues a provider request records no cache miss', async t => {
  const notifications = { records: [], async append(record) { this.records.push(record); }, async publish() {} };
  const warnings = [];
  const { review, session, created } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' }, {
    notifications,
    logger: { warn: message => warnings.push(message) },
    create: async () => { throw new Error('simulated create failure'); },
  });
  session('parent').turn(1);
  await review.runNow('parent');
  const [record] = await settle(review);
  assert.equal(created.length, 1, 'the child creation was attempted');
  assert.equal(record.error, 'CREATE_FAILED');
  assert.equal(record.cacheReadTokens, 0);
  assert.equal(record.cacheMiss, false, 'no sampled request means no cache miss evidence');
  assert.deepEqual(warnings, [], 'an unsampled cache must not log CACHE_MISS');
  assert.equal(notifications.records[0].cacheMiss, false);
});

test('safe runs record zeroed cache fields and no miss', async t => {
  const notifications = { records: [], async append(record) { this.records.push(record); }, async publish() {} };
  const { review, session } = harness(t, {}, { notifications,
    usage: [{ inputTokens: 9, outputTokens: 4, cacheReadTokens: 77 }] });
  session('parent').turn(1);
  await review.runNow('parent');
  const [record] = await settle(review);
  assert.equal(record.cacheReadTokens, 0);
  assert.equal(record.cacheMiss, false);
  assert.equal(notifications.records[0].cacheReadTokens, 0);
  assert.equal(notifications.records[0].cacheMiss, false);
});

test('warm review prompt drives skill_manage actions while the safe prompt is unchanged', async t => {
  const warmRun = harness(t, { reviewRoute:'session', reviewCache:'warm', reviewSkillsEnabled:true,
    reviewConsentVersion:'full-transcript-warm-v1' });
  warmRun.session('parent').turn(1);
  await warmRun.review.runNow('parent');
  await settle(warmRun.review);
  const warmText = warmRun.children[0].prompts[0].content[0].text;
  assert.match(warmText, /skill_manage/);
  for (const action of ['read', 'create', 'update']) assert.match(warmText, new RegExp(`"${action}"`));
  assert.match(warmText, /staged for owner approval/);
  assert.match(warmText, /Nothing to save/);
  assert.match(warmText, /Tool budget: 8; step budget: 12/);
  assert.match(warmText, /Current memory and usage: /);
  assert.match(warmText, /Skill catalog: /);
  assert.ok(!warmText.includes('memory:review'), 'warm must not reintroduce the review system section');
  assert.ok(!warmText.includes('Use skill tools only'), 'warm must not name the safe scoped skill tools');

  const safeRun = harness(t, { reviewSkillsEnabled:true });
  safeRun.session('parent').turn(1);
  await safeRun.review.runNow('parent');
  await settle(safeRun.review);
  const safeText = safeRun.children[0].prompts[0].content[0].text;
  assert.match(safeText, /Use skill tools only for reusable procedures/);
  assert.ok(!safeText.includes('skill_manage'), 'safe must not name the warm global skill tool');
  assert.match(safeText, /Nothing to save/);
});

test('warm prompt does not claim skill writes when skills are disabled', async t => {
  const { review, session, children } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' });
  session('parent').turn(1);
  await review.runNow('parent');
  await settle(review);
  const text = children[0].prompts[0].content[0].text;
  assert.match(text, /only reading an existing SKILL\.md/);
  assert.match(text, /skill_manage action "read"/);
  assert.doesNotMatch(text, /action "create"/, 'a disabled warm review must not advertise create');
  assert.doesNotMatch(text, /action "update"/, 'a disabled warm review must not advertise update');
});

test('warm consent and the session route gate the warm run path', async t => {
  const safeConsent = harness(t, { reviewRoute:'session', reviewCache:'warm', reviewConsentVersion:'full-transcript-v1' });
  safeConsent.session('parent').turn(1);
  assert.equal(safeConsent.review.status().enabled, false);
  await assert.rejects(safeConsent.review.runNow('parent'), { code:'memory/review-disabled' });

  const fixedWarm = harness(t, { reviewRoute:'fixed', reviewCache:'warm', reviewConsentVersion:'full-transcript-warm-v1' });
  fixedWarm.session('parent').turn(1);
  assert.equal(fixedWarm.review.status().enabled, false, 'fixed warm stays ineligible at admission');
  assert.equal(fixedWarm.created.length, 0);
});

test('safe setup keeps runtime-context suppression and the review system section', async t => {
  const { review, session, prompt, setup } = harness(t, { reviewRoute:'session' });
  session('parent').turn(1);
  await review.runNow('parent');
  await settle(review);
  assert.equal(prompt.suppressed, 1);
  assert.deepEqual(prompt.sections.map(section => section.name), ['memory:review']);
  assert.deepEqual({ order:prompt.sections[0].order, complete:prompt.sections[0].complete },
    { order:0, complete:true });
  assert.deepEqual(setup.register.map(tool => tool.name), ['memory']);
  assert.deepEqual(setup.restrict, [{ allow: [] }]);
});

test('a warm failed write settles partial with a stable error', async t => {
  const notifications = { records: [], async append(record) { this.records.push(record); }, async publish() {} };
  const sources = createReviewSources();
  const { review, session } = harness(t, { reviewRoute:'session', reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1' }, {
    notifications,
    sources,
    observe() {
      sources.observeMemory('parent', { staged:true });
      sources.observeFailure('parent', 'memory/blocked');
    },
  });
  session('parent').turn(1);
  await review.runNow('parent');
  const [record] = await settle(review);
  assert.equal(record.status, 'partial', 'a staged write plus a failed write is partial');
  assert.equal(record.result, 'memory');
  assert.equal(record.error, 'BLOCKED');
  assert.equal(record.reason, null);
  assert.equal(notifications.records[0].status, 'partial');
  assert.equal(notifications.records[0].error, 'BLOCKED');
});

test('a review run claims the child provenance for its parent and releases it on dispose', async t => {
  const sources = createReviewSources();
  let childId;
  let observed;
  const { review, session } = harness(t, {}, {
    sources,
    async create(options) {
      childId = options.sessionId;
      const agent = { id:options.sessionId, session:{ id:options.sessionId, append() {} },
        model:{ select() {} }, phase:{ kind:'idle' },
        followup() {}, whenIdle: async () => { observed = sources.parentOf(childId); return { kind:'completed' }; },
        cancel() {} };
      await options.setup({ tools:{ restrict() {}, guard() {}, register() {} },
        systemPrompt:{ section() {}, suppressRuntimeContext() {} }, on() {} }, agent);
      return { agent, async dispose() {} };
    },
  });
  session('parent').turn(1);
  await review.runNow('parent');
  await settle(review);
  assert.equal(observed, 'parent', 'the child must be mapped while its tools can run');
  assert.equal(sources.parentOf(childId), undefined, 'disposal must remove the mapping');
});
