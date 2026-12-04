import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { basename, dirname, join } from 'node:path';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { appendPluginRecord } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';

export const inject = ['tools', 'llm', 'agents', 'sessions', 'sessionPersistence', 'sessionQuery'];
const provider = 'memory-m2-fixture';
const model = 'fixture';
const path = '/api/dsh-memory-fixture/m2';
const modelInfo = { provider, id: model, name: model, context: { contextWindow: 65536 } };
const textOf = message => message.content.filter(block => block.type === 'text').map(block => block.text).join('');

// Stable serialization for tool schemas: function members are runtime plumbing,
// not provider-visible schema, and property order must not decide a cache hit.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item)).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).filter(key => typeof value[key] !== 'function' && value[key] !== undefined)
      .sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'undefined';
}

function systemText(options) {
  const values = [];
  if (options.system !== undefined && options.system !== null) {
    values.push(typeof options.system === 'string' ? options.system : canonical(options.system));
  }
  for (const message of options.messages ?? []) if (message.role === 'system') values.push(textOf(message));
  return values;
}

// Cache evidence is derived, never scripted: a parent request is the textual
// prefix the child must reproduce for the provider cache to hit. The fixture
// reports what it observed so acceptance can re-check the same values.
function compareCache(parent, options, system, toolSchemas) {
  if (!parent) return { found: false, system: false, tools: false, messages: false, common: 0, hit: false };
  const messages = options.messages ?? [];
  const length = Math.min(messages.length, parent.messages.length);
  let common = 0;
  while (common < length && isDeepStrictEqual(messages[common], parent.messages[common])) common++;
  const systemMatch = isDeepStrictEqual(system, parent.system);
  const toolsMatch = canonical(toolSchemas) === canonical(parent.toolSchemas);
  const messagesPrefix = common === parent.messages.length;
  return { found: true, system: systemMatch, tools: toolsMatch, messages: messagesPrefix,
    common, parentMessages: parent.messages.length, childMessages: messages.length,
    hit: systemMatch && toolsMatch && messagesPrefix };
}

const usageFor = (hit, first) => hit
  ? { inputTokens: 4096, outputTokens: 32, totalTokens: 4128, cacheReadTokens: 2048, cacheWriteTokens: first ? 128 : 0 }
  : { inputTokens: 4096, outputTokens: 32, totalTokens: 4128, cacheReadTokens: 0, cacheWriteTokens: 0 };

class FixtureAdapter extends LlmAdapter {
  constructor(activeTurns, script, sessions) {
    super();
    this.activeTurns = activeTurns;
    this.script = script;
    this.sessions = sessions;
  }
  async listModels() { return [modelInfo]; }
  async resolveModel() { return modelInfo; }
  async *stream(options) {
    if (options.sessionId?.startsWith('review-') && !this.activeTurns.has(options.sessionId)) {
      const session = this.sessions.get(options.sessionId);
      const parentId = session?.header.parentSession;
      const parent = parentId ? this.script.parentRequests.get(parentId) : undefined;
      const first = (this.script.requests.get(options.sessionId) ?? 0) === 0;
      this.script.requests.set(options.sessionId, (this.script.requests.get(options.sessionId) ?? 0) + 1);
      const system = systemText(options);
      const toolSchemas = options.tools ?? [];
      const cache = compareCache(parent, options, system, toolSchemas);
      const warm = this.script.cache === 'warm';
      this.script.captured.push({
        sessionId: options.sessionId, provider: options.provider, model: options.model,
        maxTokens: options.maxTokens, messages: options.messages, tools: options.tools?.map(tool => tool.name) ?? [],
        toolSchemas, system, payload: options.messages.map(textOf), parentSession: parentId, first, warm, cache,
        ...(warm ? { parent } : {}),
        policy: this.script.policies.get(options.sessionId),
      });
      const next = this.script.queue.shift();
      if (next === null) {
        await new Promise(resolve => {
          if (options.signal?.aborted) resolve();
          else options.signal?.addEventListener('abort', resolve, { once: true });
        });
        return;
      }
      if (warm) yield { type: 'usage', usage: usageFor(cache.hit, first) };
      if (typeof next === 'object') {
        const block = { type: 'tool-call', id: 'review-call-' + randomUUID(), name: next.name, arguments: JSON.stringify(next.args) };
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
        yield { type: 'block-end', index: 0, block };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      const text = next ?? 'Nothing to save';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    const turn = this.activeTurns.get(options.sessionId);
    assert.ok(turn && options.purpose === undefined, 'unexpected auxiliary or untracked model request');
    assert.equal(options.provider, provider);
    assert.equal(options.model, model);
    assert.equal(options.system, undefined, 'this fixture expects the Agent-loop message-based system prompt');
    turn.parentRequest = { provider: options.provider, model: options.model, maxTokens: options.maxTokens,
      system: systemText(options), toolSchemas: options.tools ?? [], messages: options.messages };
    this.script.parentRequests.set(options.sessionId, turn.parentRequest);
    const calls = options.messages.flatMap(message => message.role === 'assistant'
      ? message.content.filter(block => block.type === 'tool-call' && block.id === turn.callId) : []);
    const results = options.messages.filter(message => message.role === 'tool' && message.source.callId === turn.callId);
    turn.requests.push({
      system: options.messages.filter(message => message.role === 'system').map(textOf),
      tool: options.tools?.find(tool => tool.name === 'memory'),
      humanMessages: options.messages.filter(message => message.role === 'user' && message.source?.kind === 'user').map(textOf),
      calls,
      results,
    });
    if (turn.args !== undefined && turn.requests.length === 1) {
      assert.ok(options.tools?.some(tool => tool.name === 'memory'), 'native memory tool is missing');
      const block = { type: 'tool-call', id: turn.callId, name: 'memory', arguments: JSON.stringify(turn.args) };
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    assert.equal(results.length, turn.args === undefined ? 0 : 1, 'missing native tool-result continuation');
    if (turn.curation) {
      const block = { type: 'reasoning', text: 'fixture-parent-reasoning-only' };
      yield { type: 'block-start', index: 0, blockType: 'reasoning' };
      yield { type: 'reasoning-delta', index: 0, text: block.text };
      yield { type: 'block-end', index: 0, block };
    }
    const text = 'M2 fixture assistant';
    const index = turn.curation ? 1 : 0;
    yield { type: 'block-start', index, blockType: 'text' };
    yield { type: 'text-delta', index, text };
    yield { type: 'block-end', index, block: { type: 'text', text } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export function apply(ctx) {
  const profile = ctx.get('profileContext');
  const scratch = process.env.DSH_MEMORY_M2_SCRATCH;
  assert.ok(scratch && /^m2\.[\w-]+$/.test(basename(scratch)) && basename(dirname(scratch)) === '.scratch',
    'M2 adapter may run only in a fresh .scratch/m2.* workspace');
  assert.equal(profile.home, scratch);
  assert.equal(process.env.DSH_HOME, scratch);
  assert.equal(process.env.HOME, join(scratch, 'home'));
  assert.match(profile.name, /^memory-m2(?:-secondary)?$/);
  assert.equal(profile.dir, join(scratch, 'profiles', profile.name));
  assert.equal(profile.cwd, join(scratch, 'project'));

  const members = new Map();
  const activeTurns = new Map();
  const script = { queue: [], captured: [], policies: new Map(), parentRequests: new Map(), requests: new Map(), cache: 'safe' };
  ctx.llm.registerAdapter([provider], new FixtureAdapter(activeTurns, script, ctx.sessions));
  ctx.on('tools/pre-execute', async (execution, next) => {
    if (!script.holdTool || !execution.agent?.id.startsWith('review-')) return next();
    script.holdTool = false;
    script.heldTool = execution.name;
    const { signal } = execution;
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    signal.throwIfAborted();
  });
  ctx.on('tools/result', (execution, result) => {
    const turn = activeTurns.get(execution.agent?.id);
    if (turn && execution.name === 'memory') {
      turn.outcomes.push(result);
      if (turn.curation) turn.disposeMarker = execution.agent.ctx.tools.register(defineTool({
        name: 'fixture-parent-developer-only', description: 'Synthetic parent-only tool.', parameters: {}, execute() {},
      }));
    }
  });
  ctx.on('session/event', (session, event) => {
    if (session.id.startsWith('review-') && event.type === 'approval/policy') script.policies.set(session.id, event.data.policy);
    const turn = activeTurns.get(session.id);
    if (!turn) return;
    turn.events.push(event.type);
    if (event.type === 'tool/call' || event.type === 'tool/result') turn.toolEvents.push({ type: event.type, data: event.data });
    if (event.type === 'turn/end') turn.resolve(event.data.reason.kind);
  });

  const agentOptions = { provider, model };
  async function control({ operation, alias, marker, args, curation }) {
    assert.match(alias, /^(primary|fresh|blocked|invalid|empty)$/);
    let member = members.get(alias);
    if (operation === 'create') {
      assert.ok(!member, 'fixture Agent alias already exists');
      const id = randomUUID();
      const handle = await ctx.agents.create({ sessionId: id, meta: { cwd: profile.cwd }, agentOptions });
      members.set(alias, { id, handle });
      return { id, firstLiveSeq: handle.agent.session.firstLiveSeq };
    }
    assert.ok(member, 'unknown fixture Agent alias');
    if (operation === 'resume') {
      assert.equal(member.handle, undefined, 'dispose before resuming the fixture Agent');
      assert.equal(ctx.agents.get(member.id), undefined);
      assert.equal(ctx.sessions.get(member.id), undefined);
      member.handle = await ctx.agents.resume({ resumeSessionId: member.id, agentOptions });
      assert.notEqual(member.handle.agent, member.disposedAgent?.deref(), 'resumed Agent reused the disposed instance');
      assert.equal(member.handle.agent.session.id, member.id);
      return { id: member.id, firstLiveSeq: member.handle.agent.session.firstLiveSeq };
    }
    assert.ok(member.handle, 'fixture Agent is not live');
    if (operation === 'dispose') {
      const id = member.id;
      await member.handle.dispose();
      member.disposedAgent = new WeakRef(member.handle.agent);
      member.handle = undefined;
      assert.equal(ctx.agents.get(id), undefined);
      assert.equal(ctx.sessions.get(id), undefined);
      const persisted = await ctx.sessionPersistence.stat(id);
      assert.equal(persisted?.header.id, id, 'Agent disposal did not leave a persisted session');
      assert.ok(persisted.sizeBytes > 0, 'session must be materialized by the JSONL backend');
      return { id, persisted: true };
    }
    if (operation === 'late-event') {
      appendPluginRecord(member.handle.agent.session, 'plugin:memory-fixture/late', { marker: 'fixture-parent-post-boundary-only' });
      return { appended: true };
    }
    if (operation === 'drift-parent-request') {
      const parent = script.parentRequests.get(member.id);
      assert.ok(parent, 'fixture parent has no recorded request to drift');
      parent.system.push('fixture-cache-drift');
      return { drifted: true };
    }
    assert.equal(operation, 'turn', 'unsupported fixture operation');
    assert.match(marker, /^M2 [a-z0-9 -]+$/);
    const { promise, resolve } = Promise.withResolvers();
    const turn = { args, curation, callId: 'memory-m2-' + randomUUID(), resolve, requests: [], events: [], toolEvents: [], outcomes: [] };
    const disposePrompt = curation && member.handle.agent.ctx.systemPrompt.section({
      name: 'fixture:parent-curation', order: 10, text: () => 'fixture-parent-system-only',
    });
    activeTurns.set(member.id, turn);
    const timer = setTimeout(() => resolve('timeout'), 8000);
    try {
      member.handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: marker }] }));
      const reason = await promise;
      return { reason, callId: turn.callId, requests: turn.requests, events: turn.events,
        toolEvents: turn.toolEvents, outcomes: turn.outcomes };
    } finally {
      clearTimeout(timer);
      turn.disposeMarker?.();
      if (disposePrompt) disposePrompt();
      activeTurns.delete(member.id);
    }
  }

  ctx.inject(['connection'], scope => {
    const connection = scope.get('connection');
    connection.fetch.register({ path, methods: ['GET'], requestBody: 'buffered', fetch() {
      return Response.json({ home: profile.home, profile: profile.name, cwd: profile.cwd,
        outputSchema: ctx.tools.get('memory')?.output.schema });
    } });
    let busy = false;
    // rc.5 owns one exact registration per path (not per path/method pair).
    connection.fetch.register({ path: path + '/control', methods: ['POST'], requestBody: 'streaming', async fetch(request) {
      if (busy) return new Response(null, { status: 409 });
      busy = true;
      try {
        const args = await request.json();
        if (args.operation==='script-review') {
          assert.ok(Array.isArray(args.responses) && args.responses.every(item => item === null || typeof item === 'string'
            || (typeof item === 'object' && typeof item.name === 'string' && item.args && typeof item.args === 'object')));
          assert.ok(args.cache === undefined || args.cache === 'safe' || args.cache === 'warm');
          script.cache = args.cache ?? 'safe';
          script.queue.push(...args.responses);
          script.captured.length = 0;
          script.requests.clear();
          return Response.json({ scripted: args.responses.length, cache: script.cache });
        }
        if (args.operation==='captured-review') {
          return Response.json({ captured: script.captured, remaining: script.queue.length, heldTool: script.heldTool });
        }
        if (args.operation === 'hold-review-tool') {
          script.holdTool = true;
          script.heldTool = null;
          return Response.json({ held: true });
        }
        if (args.operation==='review-session') {
          assert.match(args.reviewId, /^review-[a-z0-9-]+$/);
          const persisted = await ctx.sessionPersistence.stat(args.reviewId);
          using observation = persisted ? await ctx.sessionQuery.observeSession(args.reviewId, { projectionMode: 'none' }) : null;
          return Response.json({ live: !!ctx.agents.get(args.reviewId), persisted: !!persisted, parentSession: persisted?.header.parentSession,
            containsLateEvent: observation?.events.some(event => event.type === 'plugin:memory-fixture/late') ?? false });
        }
        if (args.operation === 'shadow-skill') {
          assert.match(args.name, /^fixture-shadow-[a-z]+$/);
          const dispose = ctx.get('skills').register({ name: args.name, source: 'runtime',
            description: 'Synthetic higher-priority skill.', content: 'Fixture only.' });
          scope.effect(() => dispose);
          return Response.json({ registered: true });
        }
        if (args.operation==='guest-check') {
          const dispatcher=connection.createSharedFetchHandler('/api');
          const guest=connection.createPeer({principal:{kind:'memory-fixture-guest'},interactions:'none'});
          try {
            const read = await dispatcher.fetch(new Request('http://dsh.internal/api/dsh-memory/state'),guest);
            const write = await dispatcher.fetch(new Request('http://dsh.internal/api/dsh-memory/write',{
              method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(args.write),
            }),guest);
            return Response.json({read:read.status,write:write.status});
          } finally { await guest.dispose(); }
        }
        return Response.json(await control(args));
      } catch (error) {
        // Only fixture operations and synthetic data reach this route. Do not echo URLs or headers.
        return Response.json({ error: error instanceof Error ? error.message : 'fixture control failed' }, { status: 500 });
      } finally { busy = false; }
    } });
  }, 'M2 scratch owner Fetch');
}
