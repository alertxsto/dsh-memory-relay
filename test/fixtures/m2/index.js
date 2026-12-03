import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';

export const inject = ['tools', 'llm', 'agents', 'sessions', 'sessionPersistence'];
const provider = 'memory-m2-fixture';
const model = 'fixture';
const path = '/api/dsh-memory-fixture/m2';
const modelInfo = { provider, id: model, name: model, context: { contextWindow: 65536 } };
const textOf = message => message.content.filter(block => block.type === 'text').map(block => block.text).join('');

class FixtureAdapter extends LlmAdapter {
  constructor(activeTurns, script) {
    super();
    this.activeTurns = activeTurns;
    this.script = script;
  }
  async listModels() { return [modelInfo]; }
  async resolveModel() { return modelInfo; }
  async *stream(options) {
    if (options.purpose === 'memory-review') {
      this.script.captured.push({
        purpose: options.purpose, provider: options.provider, model: options.model,
        maxTokens: options.maxTokens, temperature: options.temperature,
        system: options.system,
        payload: options.messages.map(message => message.content.filter(block => block.type === 'text').map(block => block.text).join('')),
      });
      const next = this.script.queue.shift();
      if (next === null) {
        await new Promise((resolve) => {
          if (options.signal?.aborted) resolve();
          else options.signal?.addEventListener('abort', resolve, { once: true });
        });
        return;
      }
      const text = typeof next === 'string' ? next : JSON.stringify({ memory: [], skill_candidates: [], summary: 'nothing durable' });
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
    const text = 'M2 fixture assistant';
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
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
  const script = { queue: [], captured: [] };
  ctx.llm.registerAdapter([provider], new FixtureAdapter(activeTurns, script));
  ctx.on('tools/result', (execution, result) => {
    const turn = activeTurns.get(execution.agent?.id);
    if (turn && execution.name === 'memory') turn.outcomes.push(result);
  });
  ctx.on('session/event', (session, event) => {
    const turn = activeTurns.get(session.id);
    if (!turn) return;
    turn.events.push(event.type);
    if (event.type === 'tool/call' || event.type === 'tool/result') turn.toolEvents.push({ type: event.type, data: event.data });
    if (event.type === 'turn/end') turn.resolve(event.data.reason.kind);
  });

  const agentOptions = { provider, model };
  async function control({ operation, alias, marker, args }) {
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
    assert.equal(operation, 'turn', 'unsupported fixture operation');
    assert.match(marker, /^M2 [a-z0-9 -]+$/);
    const { promise, resolve } = Promise.withResolvers();
    const turn = { args, callId: 'memory-m2-' + randomUUID(), resolve, requests: [], events: [], toolEvents: [], outcomes: [] };
    activeTurns.set(member.id, turn);
    const timer = setTimeout(() => resolve('timeout'), 8000);
    try {
      member.handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: marker }] }));
      const reason = await promise;
      return { reason, callId: turn.callId, requests: turn.requests, events: turn.events,
        toolEvents: turn.toolEvents, outcomes: turn.outcomes };
    } finally {
      clearTimeout(timer);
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
          assert.ok(Array.isArray(args.responses) && args.responses.every(item => item === null || typeof item === 'string'));
          script.queue.push(...args.responses);
          script.captured.length = 0;
          return Response.json({ scripted: args.responses.length });
        }
        if (args.operation==='captured-review') {
          return Response.json({ captured: script.captured, remaining: script.queue.length });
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
