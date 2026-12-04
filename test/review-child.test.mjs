import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareSeed } from '../lib/host/review/seed.js';
import { runChild } from '../lib/host/review/child.js';
import { adoptSnapshot, createPromptRenderer, SNAPSHOT_UNAVAILABLE } from '../lib/host/prompt.js';
import { WARM_SKILLS_DISABLED } from '../lib/host/review/prompt.js';

const event = (seq, type, data) => ({ seq, type, data, time: 0 });

test('review seed preserves completed tool evidence without inherited instructions or credentials', async () => {
  const events = [
    event(0, 'developer/message', { headerSeq: 0, message: { content: [{ type: 'text', text: 'private instruction' }, { type: 'tool-addition', toolName: 'shell' }] } }),
    event(1, 'user/message', { content: [{ type: 'text', text: 'look this up' }, { type: 'file', attachment: { name: 'secret.txt' } }] }),
    event(2, 'assistant/message', { message: { content: [{ type: 'reasoning', text: 'private reasoning' }, { type: 'tool-call', id: 'call-1', name: 'lookup', arguments: '{"password":"short"}' }] }, stream: [] }),
    event(3, 'tool/call', { callId: 'call-1', name: 'lookup', arguments: '{"password":"short","id":1}' }),
    event(4, 'tool/result', { message: { toolCallId: 'call-1', content: [{ type: 'text', text: 'result text' }] }, meta: { password: 'short', detail: 'sk-abcdefghijklmnopqrstuvwx' } }),
    event(5, 'turn/end', { reason: { kind: 'completed' } }),
    event(6, 'user/message', { content: [{ type: 'text', text: 'next turn' }] }),
  ];
  let released = 0;
  const { seed, inheritedEventCount } = await prepareSeed({
    sessionQuery: { async observeSession() { return { events, [Symbol.dispose]() { released++; } }; } },
    buildForkSeed: (events, boundary) => [...events.slice(0, boundary + 1), event(boundary + 1, 'session/end-seed', { inherited: true })],
    sessionId: 'parent', boundary: 5, maxBytes: 4000,
  });
  assert.equal(released, 1);
  assert.equal(inheritedEventCount, 6);
  assert.deepEqual(seed.slice(0, inheritedEventCount).map(({ type }) => type), events.slice(0, 6).map(({ type }) => type));
  assert.equal(seed[2].data.message.content.find(block => block.type === 'tool-call').id, seed[4].data.message.toolCallId);
  assert.equal(JSON.parse(seed[3].data.arguments).id, 1);
  assert.match(JSON.stringify(seed), /result text/);
  assert.doesNotMatch(JSON.stringify(seed), /private instruction|private reasoning|secret\.txt|short|abcdefghijklmnopqrstuvwx|next turn/);
  assert.equal(events[1].data.content[1].type, 'file');
});

test('invalid and oversized seeds release their observation', async () => {
  const events = [event(0, 'turn/end', { reason: { kind: 'completed' } }), event(1, 'turn/start', {})];
  let released = 0;
  const options = {
    sessionQuery: { async observeSession() { return { events, [Symbol.dispose]() { released++; } }; } },
    buildForkSeed: ([event]) => [event], sessionId: 'parent', maxBytes: 2,
  };
  await assert.rejects(prepareSeed({ ...options, boundary: 1 }), { code: 'NO_SEED' });
  await assert.rejects(prepareSeed({ ...options, boundary: 0 }), { code: 'SEED_TOO_LARGE' });
  assert.equal(released, 2);
});

test('warm seeds are the literal fork output while safe seeds stay scrubbed', async () => {
  const events = [
    event(0, 'user/message', { content: [{ type: 'text', text: 'warm lookup' }, { type: 'file', attachment: { name: 'secret.txt' } }] }),
    event(1, 'tool/call', { callId: 'call-1', name: 'lookup', arguments: '{"password":"short"}' }),
    event(2, 'tool/result', { message: { toolCallId: 'call-1', content: [{ type: 'text', text: 'result text' }] }, meta: { password: 'short' } }),
    event(3, 'turn/end', { reason: { kind: 'completed' } }),
  ];
  let built;
  const buildForkSeed = (list, boundary) => (built = [...list.slice(0, boundary + 1), event(boundary + 1, 'session/end-seed', { inherited: true })]);
  const sessionQuery = { async observeSession() { return { events, [Symbol.dispose]() {} }; } };
  const warm = await prepareSeed({ sessionQuery, buildForkSeed, sessionId: 'parent', boundary: 3, maxBytes: 4000, cache: 'warm' });
  assert.equal(warm.seed, built, 'warm must return the fork array unchanged');
  assert.deepEqual(warm.seed, built);
  assert.equal(warm.inheritedEventCount, 4);
  assert.match(JSON.stringify(warm.seed), /secret\.txt/);
  assert.ok(JSON.stringify(warm.seed).includes('short'));
  const safe = await prepareSeed({ sessionQuery, buildForkSeed, sessionId: 'parent', boundary: 3, maxBytes: 4000, cache: 'safe' });
  assert.notEqual(safe.seed, built);
  assert.doesNotMatch(JSON.stringify(safe.seed), /secret\.txt|short/);
  assert.match(JSON.stringify(safe.seed), /\[omitted non-text content\]/);
});

test('warm seeds keep the terminal byte cap instead of falling back to scrub', async () => {
  const events = [event(0, 'turn/end', { reason: { kind: 'completed' } }), event(1, 'turn/start', {})];
  let released = 0;
  const options = {
    sessionQuery: { async observeSession() { return { events, [Symbol.dispose]() { released++; } }; } },
    buildForkSeed: (list, boundary) => list.slice(0, boundary + 1), sessionId: 'parent', maxBytes: 2, cache: 'warm',
  };
  await assert.rejects(prepareSeed({ ...options, boundary: 0 }), { code: 'SEED_TOO_LARGE' });
  assert.equal(released, 1);
});

test('prompt adoption freezes the parent memory block onto the review child', async () => {
  let reads = 0;
  const store = { read(target) {
    reads++;
    return { entries: [target === 'memory' ? 'Parent memory note' : 'Parent profile note'],
      usage: { chars: 20, limit: 400, percent: 5 } };
  } };
  const render = createPromptRenderer(store, ['memory', 'user']);
  const parent = { id: 'parent' };
  const child = { id: 'child' };
  const frozen = render(parent);
  assert.match(frozen, /Parent memory note/);
  const before = reads;
  assert.equal(adoptSnapshot(parent, child), true);
  assert.equal(render(child), frozen);
  assert.equal(reads, before, 'adoption must not re-render the store');
  assert.equal(adoptSnapshot({ id: 'unknown' }, child), false);
  assert.equal(render(child), frozen);
  assert.equal(adoptSnapshot(parent, undefined), false);
  assert.equal(adoptSnapshot(undefined, { id: 'other' }), false);
  store.read = () => ({ entries: ['Changed after adoption'], usage: { chars: 5, limit: 400, percent: 1 } });
  assert.equal(render(child), frozen);
});

test('adoption never overwrites a frozen child and reports a missing parent snapshot once', async () => {
  const store = { read(target) {
    return { entries: [target + ' note'], usage: { chars: 10, limit: 400, percent: 2 } };
  } };
  const render = createPromptRenderer(store, ['memory', 'user']);
  const parent = { id: 'parent' };
  const child = { id: 'child' };
  const parentBlock = render(parent);
  store.read = () => ({ entries: ['Child-only note'], usage: { chars: 15, limit: 400, percent: 3 } });
  const childBlock = render(child);
  assert.notEqual(childBlock, parentBlock);
  const frozenWarnings = [];
  assert.equal(adoptSnapshot(parent, child, message => frozenWarnings.push(message)), false);
  assert.equal(render(child), childBlock, 'an already-frozen child block must not be overwritten');
  assert.deepEqual(frozenWarnings, [], 'a frozen child needs no warning');
  const warnings = [];
  const fresh = { id: 'fresh' };
  assert.equal(adoptSnapshot({ id: 'unknown' }, fresh, message => warnings.push(message)), false);
  assert.deepEqual(warnings, [SNAPSHOT_UNAVAILABLE]);
});

function childHarness({ whenIdle, signal, onStart, warm = false, job } = {}) {
  const calls = [];
  const handlers = new Map();
  const agent = {
    session: { append: (...args) => calls.push(args) },
    followup: message => calls.push(['followup', message]),
    whenIdle: () => whenIdle?.(handlers, agent),
    cancel: cause => calls.push(['cancel', cause]),
  };
  const handle = { agent, dispose: async () => { calls.push(['dispose']); } };
  const ctx = {
    tools: {
      restrict: filter => calls.push(['restrict', filter]),
      guard: guard => handlers.set('guard', guard),
    },
    on: (type, callback) => handlers.set(type, callback),
  };
  const options = {
    agents: { async create(input) { assert.equal(input.sessionId, 'review-1'); await input.setup(ctx, agent); return handle; } },
    job: job ?? { id: 'review-1', maxSteps: 1 }, warm, seed: [], inheritedEventCount: 0,
    signal, onStart, prompt: 'review this',
  };
  return { calls, handlers, handle, options };
}

test('child rejects a second step and never exposes inherited tools or approval prompts', async () => {
  const { calls, options } = childHarness({
    whenIdle: async (handlers, agent) => {
      const guard = handlers.get('guard');
      assert.equal(guard({ agent, name: 'memory' }), undefined);
      assert.ok(guard({ agent: {}, name: 'memory' }));
      assert.ok(guard({ agent, name: 'new_global_tool' }));
      const preStep = handlers.get('agent/pre-step');
      const enter = () => ({ kind: 'enter' });
      assert.deepEqual(await preStep({ agent }, enter), { kind: 'enter' });
      assert.deepEqual(await preStep({ agent }, enter), { kind: 'reject' });
    },
  });
  await assert.rejects(runChild(options), { code: 'STEP_LIMIT' });
  assert.deepEqual(calls.filter(([name]) => name !== 'followup'), [
    ['restrict', { allow: [] }], ['approval/policy', { policy: 'never' }], ['dispose'],
  ]);
});

test('warm review keeps the inherited surface and gates dispatch through the guard budget', async () => {
  const tally = { applied:{}, staged:{}, toolCalls:0, error:null };
  const { calls, handlers, options } = childHarness({
    warm: true, job: { id:'review-1', maxSteps:1, maxToolCalls:3, tally },
    whenIdle: async (handlers, agent) => {
      const guard = handlers.get('guard');
      assert.equal(guard({ agent, name:'memory' }), undefined);
      assert.equal(guard({ agent, name:'skill_manage' }), undefined);
      assert.equal(guard({ agent, name:'skill' }), undefined);
      assert.equal(tally.toolCalls, 3);
      for (const name of ['bash','edit','read','run_code']) assert.ok(guard({ agent, name }), name + ' must be denied');
      assert.ok(guard({ agent:{}, name:'memory' }), 'a foreign agent must be denied');
      assert.ok(guard({ agent, name:'memory' }), 'the tool budget must deny further dispatch');
      assert.equal(tally.error, 'TOOL_LIMIT');
      const preStep = handlers.get('agent/pre-step');
      const enter = () => ({ kind:'enter' });
      assert.deepEqual(await preStep({ agent }, enter), { kind:'enter' });
      assert.deepEqual(await preStep({ agent }, enter), { kind:'reject' });
    },
  });
  await assert.rejects(runChild(options), { code:'STEP_LIMIT' });
  assert.equal(calls.some(([name]) => name === 'restrict'), false, 'warm must not change the inherited tool surface');
  assert.deepEqual(calls.filter(([name]) => name !== 'followup'),
    [['approval/policy', { policy:'never' }], ['dispose']]);
});

test('warm review permits skill reads but refuses writes when skills are disabled', async () => {
  const tally = { applied:{}, staged:{}, toolCalls:0, error:null };
  const { options } = childHarness({
    warm: true, job: { id:'review-1', maxSteps:1, maxToolCalls:5, skillsEnabled:false, tally },
    whenIdle: async (handlers, agent) => {
      const guard = handlers.get('guard');
      assert.equal(guard({ agent, name:'skill_manage', arguments:{ action:'read' } }), undefined);
      assert.equal(guard({ agent, name:'skill', arguments:{ name:'workflow' } }), undefined);
      assert.equal(guard({ agent, name:'skill_manage', arguments:{ action:'create' } }), WARM_SKILLS_DISABLED);
      assert.equal(guard({ agent, name:'skill_manage', arguments:{ action:'update' } }), WARM_SKILLS_DISABLED);
      return { kind:'completed' };
    },
  });
  await runChild(options);
});

test('warm review denies every dispatch after the deadline', async () => {
  const controller = new AbortController();
  const { handlers, handle, options } = childHarness({
    warm: true, signal: controller.signal,
    job: { id:'review-1', maxSteps:1, maxToolCalls:5, tally:{ applied:{}, staged:{}, toolCalls:0, error:null } },
    whenIdle: () => {
      controller.abort(new DOMException('deadline', 'TimeoutError'));
      return new Promise(() => {});
    },
  });
  await assert.rejects(runChild(options), { code:'TIMEOUT' });
  assert.ok(handlers.get('guard')({ agent: handle.agent, name:'memory' }));
  assert.ok(handlers.get('guard')({ agent: handle.agent, name:'skill_manage' }));
});

test('deadline cancels a live child before disposal and denies further tool dispatch', async () => {
  const controller = new AbortController();
  const { calls, handlers, handle, options } = childHarness({
    signal: controller.signal,
    onStart: started => assert.equal(started, handle),
    whenIdle: () => {
      controller.abort(new DOMException('deadline', 'TimeoutError'));
      return new Promise(() => {});
    },
  });
  await assert.rejects(runChild(options), { code: 'TIMEOUT' });
  assert.ok(handlers.get('guard')({ agent: handle.agent, name: 'memory' }));
  assert.deepEqual(calls.slice(-2).map(([name]) => name), ['cancel', 'dispose']);
});

test('a hung create releases the caller on deadline and disposes a late handle', async () => {
  const controller = new AbortController();
  const { calls, handle, options } = childHarness({ signal: controller.signal });
  let publish;
  options.agents.create = ({ signal }) => new Promise(resolve => {
    assert.equal(signal, controller.signal);
    publish = resolve;
  });
  const run = runChild(options);
  controller.abort(new DOMException('deadline', 'TimeoutError'));
  await assert.rejects(run, { code: 'TIMEOUT' });
  publish(handle);
  await new Promise(setImmediate);
  assert.deepEqual(calls.map(([name]) => name), ['cancel', 'dispose']);
});

test('the published child uses its pinned route and classifies logged provider failure', async () => {
  const { calls, options, handle } = childHarness({
    whenIdle: (handlers, agent) => handlers.get('session/event')(agent.session, event(1, 'turn/end', {
      reason: { kind: 'error', error: { status: 429, message: 'private provider response' } },
    })),
    onStart: () => assert.equal(calls.at(-1)[0], 'setup'),
  });
  handle.agent.model = { select: selection => calls.push(['select', selection]) };
  options.agentOptions = { provider: 'fixed', model: 'review-model', maxTokens: 500 };
  options.setup = (_, agent) => { assert.equal(agent, handle.agent); calls.push(['setup']); };
  await assert.rejects(runChild(options), error => error.code === 'RATE_LIMIT' && !error.message.includes('private'));
  assert.deepEqual(calls.find(([name]) => name === 'select')[1], {
    provider: 'fixed', model: 'review-model', reasoningEffort: undefined,
  });
  assert.equal(calls.find(([name]) => name === 'followup')[1].content[0].text, 'review this');
  assert.equal(calls.at(-1)[0], 'dispose');
});
