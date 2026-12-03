import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { redact, withScratchWeb } from './m2/launch.mjs';

const MAX = 3200;
const analysis = (memory, candidates) => JSON.stringify({ memory, skill_candidates: candidates, summary: 'synthetic review' });
const authored = (name, body, files = null) => {
  const content = '---\nname: ' + name + '\ndescription: Synthetic reviewed procedure.\n---\n\n' + body;
  return files && files.length ? JSON.stringify({ content, files }) : JSON.stringify({ content });
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check({ request, http, memoryRoot, scratch }) {
  const skillsRoot = join(scratch, 'skills');
  const api = (route, options = {}, access) => http('/api/dsh-memory/' + route, options, access);
  const json = async response => { assert.equal(response.status, 200, 'HTTP ' + response.status); return response.json(); };
  const state = async () => json(await api('state'));
  const post = (route, body) => api(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  async function pendingUntil(predicate, timeout = 8000) {
    const end = Date.now() + timeout;
    for (;;) {
      const rows = (await state()).pending;
      const found = rows.find(predicate);
      if (found) return { rows, found };
      if (Date.now() > end) throw new Error('pending record never appeared: ' + JSON.stringify(rows));
      await wait(50);
    }
  }

  await request({ operation: 'create', alias: 'primary' });
  const turn = await request({ operation: 'turn', alias: 'primary', marker: 'M2 review evidence' });
  assert.equal(turn.reason, 'completed');
  const sessionId = turn.requests[0] ? undefined : undefined;
  const live = (await state()).review.eligible;
  assert.ok(live.length >= 1, 'review must report an eligible live turn');
  const id = live.at(-1).sessionId;
  let turnCount = 1;
  async function freshTurn() {
    turnCount++;
    const result = await request({ operation: 'turn', alias: 'primary', marker: 'M2 review evidence ' + turnCount });
    assert.equal(result.reason, 'completed');
  }

  // --- M5: add-only applies, correction stages, payload is private and bounded.
  await request({ operation: 'script-review', responses: [
    analysis([{ target: 'memory', action: 'add', content: 'Synthetic review fact about pnpm.' }], []),
  ] });
  const queued = await post('review', { sessionId: id });
  assert.equal(queued.status, 202);
  for (let i = 0; i < 120; i++) { if ((await readFile(join(memoryRoot, 'MEMORY.md'), 'utf8').catch(() => '')).includes('Synthetic review fact')) break; await wait(50); }
  assert.match(await readFile(join(memoryRoot, 'MEMORY.md'), 'utf8'), /Synthetic review fact about pnpm\./);
  const captured = await request({ operation: 'captured-review' });
  assert.equal(captured.captured.length, 1);
  const call = captured.captured[0];
  assert.equal(call.provider, 'memory-m2-fixture');
  assert.equal(call.maxTokens, 1800);
  assert.match(call.system, /opt-in DSH review model/);
  assert.match(call.payload[0], /<memory_state>/);
  assert.match(call.payload[0], /<conversation_digest>/);
  assert.doesNotMatch(call.payload[0], /revision/);
  assert.match(call.payload[0], /<skill_catalog>/);
  const catalogRows = JSON.parse(call.payload[0].match(/<skill_catalog>(.*)<\/skill_catalog>/)[1]);
  assert.ok(catalogRows.length > 0);
  for (const row of catalogRows) assert.deepEqual(Object.keys(row).sort(), ['description','name']);
  console.log('A9/A15: manual review applied an add-only batch from a bounded, private payload.');

  await freshTurn();
  await request({ operation: 'script-review', responses: [
    analysis([{ target: 'memory', action: 'patch', old_text: 'Synthetic review fact', content: 'Corrected synthetic review fact' }], []),
  ] });
  const before = (await state()).stores.memory.text;
  await post('review', { sessionId: id });
  const staged = await pendingUntil(row => row.kind === 'memory');
  assert.equal((await state()).stores.memory.text, before, 'a staged correction must not change the file');
  const detail = await json(await api('pending-detail?id=' + staged.found.id));
  assert.equal(detail.state, 'pending');
  assert.match(detail.after.text, /Corrected synthetic review fact/);
  await json(await post('pending', { id: staged.found.id, action: 'approve' }));
  assert.match(await readFile(join(memoryRoot, 'MEMORY.md'), 'utf8'), /Corrected synthetic review fact/);
  console.log('A9: background correction staged with an exact diff and applied only after owner approval.');

  // --- M6: skill create is staged, published complete, then rejected creates nothing.
  await mkdir(skillsRoot, { recursive: true, mode: 0o700 });
  const createBody = '# Synthetic reviewed skill\n\n## When to Use\n\nWhen the fixture needs it.\n\n## Procedure\n\n1. Step one.\n2. Step two.\n3. Step three.\n';
  await freshTurn();
  await request({ operation: 'script-review', responses: [
    analysis([], [{ action: 'create', name: 'synthetic-review-flow', description: 'Synthetic reviewed procedure.', goal: 'Capture the three-step flow.' }]),
    authored('synthetic-review-flow', createBody, [{ path: 'references/example.md', content: '# Example\n' }]),
  ] });
  await post('review', { sessionId: id });
  const skillRow = (await pendingUntil(row => row.kind === 'skill')).found;
  assert.equal(await stat(join(skillsRoot, 'synthetic-review-flow')).catch(() => null), null, 'skill must not exist before approval');
  const skillDetail = await json(await api('pending-detail?id=' + skillRow.id));
  assert.equal(skillDetail.skill.action, 'create');
  assert.equal(skillDetail.skill.files.length, 2);
  assert.equal(skillDetail.skill.files[0].path, 'SKILL.md');
  assert.equal(skillDetail.skill.files[0].beforeText, null);
  assert.ok(!JSON.stringify(skillDetail).includes(scratch), 'detail must not expose absolute paths');
  await json(await post('pending', { id: skillRow.id, action: 'approve' }));
  const created = join(skillsRoot, 'synthetic-review-flow');
  assert.ok((await readFile(join(created, 'SKILL.md'), 'utf8')).includes('synthetic-review-flow'));
  assert.ok((await readFile(join(created, 'references', 'example.md'), 'utf8')).includes('# Example'));
  const entries = await readdir(skillsRoot);
  assert.ok(entries.every(name => name === 'synthetic-review-flow'), 'no staging names may remain: ' + entries.join(','));
  assert.equal((await stat(join(created, 'SKILL.md'))).mode & 0o777, 0o600);
  console.log('A17: reviewed skill create stayed absent until approval, then published a complete private tree.');

  await freshTurn();
  await request({ operation: 'script-review', responses: [
    analysis([], [{ action: 'create', name: 'rejected-review-flow', description: 'Synthetic rejected procedure.', goal: 'A rejected flow.' }]),
    authored('rejected-review-flow', createBody),
  ] });
  await post('review', { sessionId: id });
  const rejected = (await pendingUntil(row => row.kind === 'skill')).found;
  await json(await post('pending', { id: rejected.id, action: 'reject' }));
  assert.equal(await stat(join(skillsRoot, 'rejected-review-flow')).catch(() => null), null);
  assert.equal((await state()).pending.length, 0);
  console.log('A17: rejecting a skill proposal leaves no tree and no pending record.');

  // --- M6: update replaces only SKILL.md and preserves support files.
  await freshTurn();
  await request({ operation: 'script-review', responses: [
    analysis([], [{ action: 'update', name: 'synthetic-review-flow', goal: 'Clarify step three.' }]),
    authored('synthetic-review-flow', createBody.replace('3. Step three.', '3. Clarified step three.')),
  ] });
  await post('review', { sessionId: id });
  const updateRow = (await pendingUntil(row => row.kind === 'skill')).found;
  const updateDetail = await json(await api('pending-detail?id=' + updateRow.id));
  assert.equal(updateDetail.skill.action, 'update');
  assert.equal(updateDetail.skill.files.length, 1);
  assert.ok(updateDetail.skill.files[0].beforeHash);
  const supportBefore = await readFile(join(created, 'references', 'example.md'), 'utf8');
  await json(await post('pending', { id: updateRow.id, action: 'approve' }));
  assert.match(await readFile(join(created, 'SKILL.md'), 'utf8'), /Clarified step three/);
  assert.equal(await readFile(join(created, 'references', 'example.md'), 'utf8'), supportBefore);
  console.log('A17: a reviewed update replaced exactly SKILL.md and preserved support documents.');
}

try {
  await withScratchWeb(check, { memoryConfig: {
    reviewEnabled: true, reviewProvider: 'memory-m2-fixture', reviewModel: 'fixture', reviewMode: 'manual',
    reviewSkillsEnabled: true, reviewMaxOutputTokens: 1800, maxPending: 8, reviewMinChars: 10,
  } });
} catch (error) { console.error(redact(error.stack ?? String(error))); process.exitCode = 1; }