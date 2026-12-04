import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { redact, withScratchWeb } from './m2/launch.mjs';

const memory = content => ({ name: 'memory', args: { target: 'memory', operations: [{ action: 'add', content }] } });
const skillName = 'warm-cache-fixture';
const secondName = 'warm-cache-second';
const thirdName = 'warm-cache-third';
const authored = name => `---\nname: ${name}\ndescription: Synthetic warm cache procedure.\n---\n\n# Warm cache fixture\n\nUse this checklist to prove the warm review can stage a skill.\n`;
const skill = name => ({ name: 'skill_manage', args: { action: 'create', name, content: authored(name) } });
const text = message => message.content.filter(block => block.type === 'text').map(block => block.text).join('');

async function check({ request, http, scratch, memoryRoot }) {
  const api = (route, body) => http('/api/dsh-memory/' + route, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  async function state() {
    const response = await api('state');
    assert.equal(response.status, 200);
    return response.json();
  }
  async function until(check, label) {
    const end = Date.now() + 5000;
    do {
      const found = await check();
      if (found) return found;
      await delay(30);
    } while (Date.now() < end);
    assert.fail(label);
  }
  const capture = () => request({ operation: 'captured-review' });
  const start = async sessionId => assert.equal((await api('review', { sessionId })).status, 202);
  const settled = async (sessionId, turn) => until(async () => {
    const current = await state();
    if (current.review.active) return null;
    return current.review.recent.find(row => row.sessionId === sessionId && row.turn === turn) ?? null;
  }, `warm review did not settle for ${sessionId} turn ${turn}`);
  const completeTurn = async (alias, marker, extra) => {
    const result = await request({ operation: 'turn', alias, marker, ...extra });
    assert.equal(result.reason, 'completed');
    return result;
  };
  const memoryBefore = await readFile(join(memoryRoot, 'MEMORY.md'), 'utf8').catch(error => error.code);

  // --- Scenario 1: an exact parent prefix is a real cache hit.
  const { id } = await request({ operation: 'create', alias: 'primary' });
  // A foreground tool call keeps a real tool-call block and tool result in the
  // parent transcript, so the warm seed must preserve both literally.
  const foregroundFact = 'Synthetic warm parent tool fact.';
  const secret = 'secret=abc123';
  const evidence = await completeTurn('primary', 'M2 warm cache evidence',
    { args: memory(foregroundFact + ' ' + secret).args });
  const foreground = await until(async () => (await state()).pending.find(row => row.kind === 'memory') ?? null,
    'the foreground tool call did not stage a memory proposal');
  assert.equal((await api('pending', { id: foreground.id, action: 'reject' })).status, 200);
  const fact = 'Synthetic warm cache memory fact.';
  await request({ operation: 'script-review', cache: 'warm', responses: [
    memory(fact), skill(skillName), skill(secondName), skill(thirdName), 'Nothing else to save',
  ] });
  await start(id);
  const record = await settled(id, 1);
  assert.equal(record.status, 'partial', 'the refused third proposal is recorded as a stable failure');
  assert.equal(record.result, 'memory+skill');
  assert.equal(record.route, 'session');
  assert.equal(record.error, 'PROPOSAL_LIMIT');
  assert.equal(record.reason, null);
  assert.deepEqual(record.applied, {});
  assert.equal(record.staged.memoryBatches, 1);
  assert.equal(record.staged.skillCreates, 2);
  assert.equal(record.toolCalls, 4);
  assert.ok(record.cacheReadTokens > 0, 'a warm prefix hit must record cache read tokens');
  assert.equal(record.cacheMiss, false);

  const { captured } = await capture();
  assert.deepEqual(captured.map(call => call.sessionId), Array(5).fill(record.jobId));
  const [first] = captured;
  assert.equal(first.first, true);
  assert.equal(first.warm, true);
  assert.equal(first.parentSession, id);
  assert.equal(first.provider, 'memory-m2-fixture');
  assert.equal(first.model, 'fixture');
  assert.ok(first.parent, 'the first warm request must expose the parent request it compared');
  // These are the actual cache prefix facts, asserted against both sides rather
  // than trusted from the adapter's boolean summary.
  assert.deepEqual(first.system, first.parent.system);
  assert.deepEqual(first.toolSchemas, first.parent.toolSchemas);
  assert.deepEqual(first.messages.slice(0, first.parent.messages.length), first.parent.messages);
  assert.equal(first.cache.found, true);
  assert.equal(first.cache.system, true);
  assert.equal(first.cache.tools, true);
  assert.equal(first.cache.messages, true);
  assert.equal(first.cache.hit, true);
  assert.ok(first.tools.includes('memory'));
  assert.ok(first.tools.includes('skill_manage'));
  assert.ok(first.parent.toolSchemas.some(tool => tool.name === 'memory'));
  assert.ok(first.parent.toolSchemas.some(tool => tool.name === 'skill_manage'));

  // The literal seed keeps the parent's tool call and tool result verbatim: no
  // redaction and no non-text placeholder, which is what distinguishes warm.
  const seedCall = first.messages.flatMap(message => message.content)
    .find(block => block.type === 'tool-call' && block.id === evidence.callId);
  assert.ok(seedCall, 'the parent tool call is missing from the warm seed');
  assert.match(seedCall.arguments, /Synthetic warm parent tool fact/);
  assert.ok(seedCall.arguments.includes(secret), 'warm seed must not scrub the tool-call arguments');
  const seedResult = first.messages.find(message => message.role === 'tool' && message.source?.callId === evidence.callId);
  assert.ok(seedResult, 'the parent tool result is missing from the warm seed');
  assert.match(text(seedResult), /Memory change proposed for approval/);
  const literalSeed = JSON.stringify([seedCall, seedResult]);
  assert.doesNotMatch(literalSeed, /\[redacted/);
  assert.doesNotMatch(literalSeed, /\[omitted non-text content\]/);

  // Beyond the parent prefix the child replays the completed assistant message,
  // adds the review prompt, and the harness appends its runtime reminder. The
  // review prompt is the only new conversational message.
  const suffix = first.messages.slice(first.parent.messages.length);
  assert.equal(suffix.length, 3);
  assert.equal(suffix[0].role, 'assistant');
  assert.equal(text(suffix[0]), 'M2 fixture assistant');
  assert.equal(suffix[1].role, 'user');
  assert.match(text(suffix[1]), /^Review the completed conversation for durable lessons/);
  assert.equal(suffix[2].role, 'user');
  assert.match(text(suffix[2]), /^<system-reminder>/);
  const introduced = suffix.filter(message => message.role === 'user' && !text(message).startsWith('<system-reminder>'));
  assert.equal(introduced.length, 1);
  assert.deepEqual(introduced[0], suffix[1]);

  // Staging is honest: writeApproval keeps memory staged and the skill tree absent.
  const staged = await state();
  assert.equal(await readFile(join(memoryRoot, 'MEMORY.md'), 'utf8').catch(error => error.code), memoryBefore);
  assert.deepEqual(staged.pending.map(row => row.kind).sort(), ['memory', 'skill', 'skill']);
  for (const name of [skillName, secondName, thirdName]) {
    assert.equal(await stat(join(scratch, 'skills', name)).catch(error => error.code), 'ENOENT');
  }
  const toolResults = captured.flatMap(call => call.messages.filter(message => message.role === 'tool')).map(text);
  assert.ok(toolResults.some(result => result.includes('[skill/proposal-limit] Review may stage at most two skill proposals.')),
    'a warm review must refuse the third skill proposal');
  for (const row of staged.pending) {
    const detail = await (await api('pending-detail?id=' + row.id)).json();
    assert.equal(detail.sessionId, id);
    assert.equal(detail.source, 'review');
  }
  const warmLog = (await readFile(join(memoryRoot, 'review.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const warmRecord = warmLog.find(row => row.jobId === record.jobId);
  assert.ok(warmRecord);
  assert.equal(warmRecord.cacheMiss, false);
  assert.ok(warmRecord.cacheReadTokens > 0);
  assert.equal(warmRecord.status, 'partial');
  assert.equal(warmRecord.error, 'PROPOSAL_LIMIT');
  assert.equal(warmLog.some(row => JSON.stringify(row).includes(fact)), false, 'review.jsonl must not carry transcript text');

  // --- Scenario 2: drifted parent state is a cache miss, never a retry.
  const { id: driftedId } = await request({ operation: 'create', alias: 'fresh' });
  await completeTurn('fresh', 'M2 warm cache drift evidence');
  await request({ operation: 'script-review', cache: 'warm', responses: ['Nothing to save'] });
  assert.deepEqual(await request({ operation: 'drift-parent-request', alias: 'fresh' }), { drifted: true });
  await start(driftedId);
  const missed = await settled(driftedId, 1);
  assert.equal(missed.status, 'ok', JSON.stringify(missed));
  assert.equal(missed.result, 'none');
  assert.equal(missed.route, 'session');
  assert.equal(missed.cacheReadTokens, 0);
  assert.equal(missed.cacheMiss, true);
  assert.equal(missed.error, null);
  assert.equal(missed.reason, null);
  const drift = await capture();
  assert.equal(drift.captured.length, 1, 'a cache miss must not retry the review');
  assert.equal(drift.remaining, 0);
  assert.equal(drift.captured[0].sessionId, missed.jobId);
  assert.equal(drift.captured[0].parentSession, driftedId);
  assert.equal(drift.captured[0].cache.found, true);
  assert.equal(drift.captured[0].cache.system, false);
  assert.equal(drift.captured[0].cache.hit, false);
  console.log('Warm review reused the exact parent system/tools/message prefix, recorded a cache hit, staged memory+skill, and recorded the refused third proposal as partial; a drifted prefix recorded cacheMiss without a retry.');
}

try {
  await withScratchWeb(check, { memoryConfig: {
    reviewEnabled: true, reviewMode: 'manual', reviewRoute: 'session', reviewRouteChosen: true,
    reviewCache: 'warm', reviewConsentVersion: 'full-transcript-warm-v1',
    reviewSkillsEnabled: true, writeApproval: true,
  } });
} catch (error) {
  console.error(redact(error.stack ?? String(error)));
  process.exitCode = 1;
}
