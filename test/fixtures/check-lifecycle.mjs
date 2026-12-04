import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { redact, withScratchWeb } from './m2/launch.mjs';

const api = (web, route, body) => web.http('/api/dsh-memory/' + route, body === undefined ? {} : {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
async function state(web) {
  const response = await api(web, 'state');
  assert.equal(response.status, 200);
  return response.json();
}
async function write(web, text) {
  const { revision } = (await state(web)).stores.memory;
  assert.equal((await api(web, 'write', { target: 'memory', text, expectedRevision: revision })).status, 200);
}
const memory = web => readFile(join(web.memoryRoot, 'MEMORY.md'), 'utf8');
const log = web => readFile(join(web.memoryRoot, 'review.jsonl'), 'utf8');

async function check(primary, { restart, secondProfile, uninstall }) {
  const text = 'Synthetic primary profile entry.';
  const skillDir = join(primary.scratch, 'skills', 'lifecycle-example');
  const skillFile = join(skillDir, 'SKILL.md');
  const skill = '---\nname: lifecycle-example\ndescription: Synthetic user skill.\n---\n\n# Example\n';
  await mkdir(skillDir, { recursive: true, mode: 0o700 });
  await writeFile(skillFile, skill, { mode: 0o600 });
  await write(primary, text);
  const savedMemory = await memory(primary);
  const { id } = await primary.request({ operation: 'create', alias: 'primary' });
  const { id: queuedId } = await primary.request({ operation: 'create', alias: 'fresh' });
  const turn = (marker, alias = 'primary') => primary.request({ operation: 'turn', alias, marker });
  await primary.request({ operation: 'script-review', responses: [
    { name: 'memory', args: { target: 'memory', operations: [
      { action: 'patch', old_text: text, content: 'Synthetic revised entry.' },
    ] } },
    'Nothing else to save',
  ] });
  assert.equal((await turn('M2 lifecycle review evidence')).reason, 'completed');
  assert.equal((await api(primary, 'review', { sessionId: id })).status, 202);
  let before;
  const deadline = Date.now() + 5000;
  do {
    before = await state(primary);
    if (before.review.recent.length && !before.review.active) break;
    await delay(40);
  } while (Date.now() < deadline);
  assert.equal(before.review.recent[0]?.status, 'ok');
  assert.equal(before.pending.length, 1);
  const savedLog = await log(primary);
  assert.equal(JSON.parse(savedLog.trim()).sessionId, id);
  await primary.request({ operation: 'script-review', responses: [
    null, { name: 'memory', args: { target: 'memory', operations: [
      { action: 'add', content: 'This queued result must never run.' },
    ] } },
  ] });
  assert.equal((await turn('M2 lifecycle active review evidence')).reason, 'completed');
  assert.equal((await api(primary, 'review', { sessionId: id })).status, 202);
  const started = Date.now() + 5000;
  while (!(await primary.request({ operation: 'captured-review' })).captured.length) {
    assert.ok(Date.now() < started, 'held review never reached the adapter');
    await delay(40);
  }
  const held = (await primary.request({ operation: 'captured-review' })).captured[0];
  assert.equal(held.parentSession, id);
  assert.deepEqual(held.tools, ['memory'], 'skill tools must not be exposed when disabled');
  assert.equal((await turn('M2 lifecycle queued review evidence', 'fresh')).reason, 'completed');
  assert.equal((await api(primary, 'review', { sessionId: queuedId })).status, 202);
  assert.equal((await state(primary)).review.progress?.jobId, held.sessionId);
  assert.equal((await primary.request({ operation: 'captured-review' })).remaining, 1);

  const restarted = await restart();
  const after = await state(restarted);
  assert.equal(await memory(restarted), savedMemory);
  assert.deepEqual(after.pending, before.pending);
  assert.deepEqual(after.review.recent, []);
  assert.deepEqual(after.review.eligible, []);
  assert.equal(after.review.active, false);
  assert.equal((await api(restarted, 'review', { sessionId: id })).status, 409);
  const restartedLog = await log(restarted);
  assert.ok(restartedLog.startsWith(savedLog));
  assert.deepEqual((await restarted.request({ operation: 'captured-review' })).captured, []);
  assert.deepEqual(await restarted.request({ operation: 'review-session', reviewId: held.sessionId }), {
    live: false, persisted: true, parentSession: id, containsLateEvent: false,
  });
  console.log('A18: persisted data survived; held and queued reviews did not replay after restart.');

  const secondary = await secondProfile();
  assert.equal((await secondary.request()).home, primary.scratch);
  assert.notEqual(secondary.memoryRoot, primary.memoryRoot);
  assert.equal((await state(secondary)).stores.memory.text, '');
  await write(secondary, 'Synthetic secondary profile entry.');
  assert.match(await memory(secondary), /Synthetic secondary profile entry\./);
  assert.equal(await memory(primary), savedMemory);
  console.log('A12: two profiles in one disposable home exposed independent memory.');

  const removed = await uninstall();
  assert.equal(Object.hasOwn(await removed.request(), 'outputSchema'), false);
  assert.equal((await api(removed, 'state')).status, 404);
  assert.equal((await api(removed, 'review', {})).status, 404);
  assert.equal(await memory(removed), savedMemory);
  assert.equal(await log(removed), restartedLog);
  assert.equal(await readFile(skillFile, 'utf8'), skill);
  console.log('A19 (Host): uninstall removed tool and owner routes without deleting memory, review log or user skill.');
}

try {
  await withScratchWeb(check, { memoryConfig: {
    reviewEnabled: true, reviewConsentVersion: 'full-transcript-v1', reviewMode: 'manual',
    reviewProvider: 'memory-m2-fixture', reviewModel: 'fixture',
  } });
} catch (error) {
  console.error(redact(error.stack ?? String(error)));
  process.exitCode = 1;
}
