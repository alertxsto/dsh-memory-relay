import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { redact, withScratchWeb } from './m2/launch.mjs';

const prefix = '/api/dsh-memory/';

async function check({ request, http, memoryRoot }) {
  const { id } = await request({ operation: 'create', alias: 'primary' });
  const { id: unionId } = await request({ operation: 'create', alias: 'fresh' });
  const turn = async (alias, number, tool) => {
    const result = await request({ operation: 'turn', alias, marker: `M2 automatic evidence ${number}`,
      ...(tool && { args: { target: 'memory', operations: [{ action: 'add', content: 'Synthetic foreground fact.' }] } }) });
    assert.equal(result.reason, 'completed');
    return result.callId;
  };

  async function state() {
    const response = await http(prefix + 'state');
    assert.equal(response.status, 200);
    return response.json();
  }

  async function settled(sessionId, turn, result) {
    const deadline = Date.now() + 5000;
    do {
      const current = await state();
      const record = current.review.recent.find(row => row.sessionId === sessionId && row.turn === turn);
      if (record && !current.review.active) {
        assert.equal(record.status, 'ok');
        assert.equal(record.result, result);
        return record;
      }
      await delay(30);
    } while (Date.now() < deadline);
    assert.fail(`automatic review did not finish for ${sessionId} turn ${turn}`);
  }

  const fact = 'Synthetic automatic memory fact.';
  await request({ operation: 'script-review', responses: [
    { name: 'memory', args: { target: 'memory', operations: [{ action: 'add', content: fact }] } },
    'Nothing else to save',
  ] });
  const calls = [];
  for (let n = 1; n <= 9; n++) calls.push(await turn('primary', n, true));
  assert.equal((await state()).review.active, false);
  assert.deepEqual((await state()).review.recent, []);
  assert.deepEqual((await request({ operation: 'captured-review' })).captured, []);
  await turn('primary', 10, false);
  const memory = await settled(id, 10, 'memory');
  assert.equal(memory.applied.memoryAdded, 1);
  assert.ok((await state()).stores.memory.text.includes(fact));
  const memoryCalls = (await request({ operation: 'captured-review' })).captured;
  assert.deepEqual(memoryCalls.map(call => call.sessionId), [memory.jobId, memory.jobId]);
  assert.ok(memoryCalls[0].payload.some(text => text.includes('M2 automatic evidence 1')));

  // A memory-only job must not reset the nine tool calls.
  const tenthCall = await turn('primary', 11, true);
  const skill = await settled(id, 11, 'none');
  const skillRequests = (await request({ operation: 'captured-review' })).captured.slice(2);
  assert.deepEqual(skillRequests.map(call => call.sessionId), [skill.jobId]);
  const messages = JSON.stringify(skillRequests[0].messages);
  for (const callId of [...calls, tenthCall]) assert.ok(messages.includes(callId));
  assert.ok(skillRequests[0].messages.filter(message => message.role === 'tool').length >= 10);

  await request({ operation: 'script-review', responses: [] });
  for (let n = 1; n <= 9; n++) await turn('fresh', n, true);
  assert.equal((await state()).review.active, false);
  assert.deepEqual((await request({ operation: 'captured-review' })).captured, []);
  await turn('fresh', 10, true);
  const union = await settled(unionId, 10, 'none');
  assert.deepEqual((await request({ operation: 'captured-review' })).captured.map(call => call.sessionId), [union.jobId]);
  // The union job consumes both counters; another tool turn must not trigger either.
  await turn('fresh', 11, true);
  assert.equal((await state()).review.active, false);
  assert.deepEqual((await state()).review.recent.map(row => row.jobId), [union.jobId, skill.jobId, memory.jobId]);
  const log = (await readFile(join(memoryRoot, 'review.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(log.map(row => [row.jobId, row.result]), [[memory.jobId, 'memory'], [skill.jobId, 'none'], [union.jobId, 'none']]);
  console.log('Automatic review gates at ten turns or tools, preserves the other counter, and coalesces simultaneous triggers.');
}

try {
  await withScratchWeb(check, { memoryConfig: {
    reviewEnabled: true, reviewConsentVersion: 'full-transcript-v1', reviewMode: 'automatic',
    reviewProvider: 'memory-m2-fixture', reviewModel: 'fixture', reviewSkillsEnabled: true,
  } });
} catch (error) {
  console.error(redact(error.stack ?? String(error)));
  process.exitCode = 1;
}
