import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { redact, withScratchWeb } from './m2/launch.mjs';

const memory = (...operations) => ({ name: 'memory', args: { target: 'memory', operations } });
const skill = (action, name, fields = {}) => ({ name: 'skill_' + action, args: { name, ...fields } });
const authored = (name, body) => '---\nname: ' + name + '\ndescription: Synthetic reviewed procedure.\n---\n\n' + body;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check({ request, http, memoryRoot, scratch }) {
  const skillsRoot = join(scratch, 'skills');
  const api = (route, options = {}, access) => http('/api/dsh-memory/' + route, options, access);
  const json = async response => { assert.equal(response.status, 200, 'HTTP ' + response.status); return response.json(); };
  const state = async () => json(await api('state'));
  const post = (route, body) => api(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  async function review(responses, result) {
    await request({ operation: 'script-review', responses: [...responses, 'Nothing else to save'] });
    assert.equal((await post('review', { sessionId: id })).status, 202);
    const end = Date.now() + 5000;
    for (;;) {
      const current = await state();
      const record = current.review.recent.find(row => row.sessionId === id && row.turn === turnCount);
      if (record && !current.review.active) {
        assert.equal(record.status, 'ok', JSON.stringify(record));
        assert.equal(record.result, result);
        assert.equal(record.toolCalls, responses.length);
        return { record, pending: current.pending };
      }
      assert.ok(Date.now() < end, 'review did not settle');
      await wait(30);
    }
  }

  const { id } = await request({ operation: 'create', alias: 'primary' });
  const turn = await request({ operation: 'turn', alias: 'primary', marker: 'M2 review evidence' });
  assert.equal(turn.reason, 'completed');
  assert.ok((await state()).review.eligible.some(row => row.sessionId === id));
  let turnCount = 1;
  async function freshTurn() {
    turnCount++;
    const result = await request({ operation: 'turn', alias: 'primary', marker: 'M2 review evidence ' + turnCount });
    assert.equal(result.reason, 'completed');
  }

  const added = await review([memory({ action: 'add', content: 'Synthetic review fact about pnpm.' })], 'memory');
  assert.equal(added.record.applied.memoryAdded, 1);
  assert.deepEqual(added.pending, []);
  assert.match(await readFile(join(memoryRoot, 'MEMORY.md'), 'utf8'), /Synthetic review fact about pnpm\./);
  const captured = await request({ operation: 'captured-review' });
  assert.equal(captured.captured.length, 2);
  const call = captured.captured[0];
  assert.equal(call.provider, 'memory-m2-fixture');
  assert.equal(call.maxTokens, 1800);
  assert.equal(call.model, 'fixture');
  assert.equal(added.record.route, 'fixed');
  assert.equal(call.parentSession, id);
  assert.equal(call.purpose, undefined);
  const prompt = call.payload.find(text => text.includes('Skill catalog: '));
  assert.match(prompt, /Current memory and usage:/);
  const catalogRows = JSON.parse(prompt.split('\n').find(line => line.startsWith('Skill catalog: ')).slice('Skill catalog: '.length));
  assert.ok(catalogRows.length > 0);
  for (const row of catalogRows) assert.deepEqual(Object.keys(row).sort(), ['description','name']);
  console.log('A9/A15: a fixed-route manual review applied a native add and received a scoped skill catalog.');

  await freshTurn();
  const before = await readFile(join(memoryRoot, 'MEMORY.md'));
  const staged = await review([memory({ action: 'patch', old_text: 'Synthetic review fact', content: 'Corrected synthetic review fact' })], 'memory');
  assert.equal(staged.record.staged.memoryBatches, 1);
  assert.deepEqual(await readFile(join(memoryRoot, 'MEMORY.md')), before, 'a staged correction must not change the file');
  const detail = await json(await api('pending-detail?id=' + staged.pending[0].id));
  assert.equal(detail.state, 'pending');
  assert.match(detail.after.text, /Corrected synthetic review fact/);
  assert.equal(detail.sessionId, id);
  await json(await post('pending', { id: staged.pending[0].id, action: 'approve' }));
  assert.match(await readFile(join(memoryRoot, 'MEMORY.md'), 'utf8'), /Corrected synthetic review fact/);
  console.log('A9: background correction staged with an exact diff and applied only after owner approval.');

  // --- M6: skill create is staged, published complete, then rejected creates nothing.
  await mkdir(skillsRoot, { recursive: true, mode: 0o700 });
  const createBody = '# Synthetic reviewed skill\n\n## When to Use\n\nWhen the fixture needs it.\n\n## Procedure\n\n1. Step one.\n2. Step two.\n3. Step three.\n';
  await freshTurn();
  const creation = await review([skill('create', 'synthetic-review-flow', {
    content: authored('synthetic-review-flow', createBody), files: [{ path: 'references/example.md', content: '# Example\n' }],
  })], 'skill');
  assert.equal(creation.record.staged.skillCreates, 1);
  const [skillRow] = creation.pending;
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
  const rejectedName = 'rejected-review-flow';
  const { pending: [rejected] } = await review([skill('create', rejectedName, {
    content: authored(rejectedName, createBody),
  })], 'skill');
  await json(await post('pending', { id: rejected.id, action: 'reject' }));
  assert.equal(await stat(join(skillsRoot, 'rejected-review-flow')).catch(() => null), null);
  assert.equal((await state()).pending.length, 0);
  console.log('A17: rejecting a skill proposal leaves no tree and no pending record.');

  // --- M6: update replaces only SKILL.md and preserves support files.
  await freshTurn();
  const previousSkill = await readFile(join(created, 'SKILL.md'));
  const expectedHash = createHash('sha256').update(previousSkill).digest('hex');
  const updated = await review([
    skill('read', 'synthetic-review-flow'),
    skill('update', 'synthetic-review-flow', { expectedHash,
      content: authored('synthetic-review-flow', createBody.replace('3. Step three.', '3. Clarified step three.')) }),
  ], 'skill');
  assert.equal(updated.record.staged.skillUpdates, 1);
  assert.deepEqual(await readFile(join(created, 'SKILL.md')), previousSkill);
  const [updateRow] = updated.pending;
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
    reviewEnabled: true, reviewConsentVersion: 'full-transcript-v1', reviewMode: 'manual',
    reviewRoute: 'fixed', reviewProvider: 'memory-m2-fixture', reviewModel: 'fixture',
    reviewSkillsEnabled: true, reviewMaxOutputTokens: 1800, maxPending: 8,
  } });
} catch (error) { console.error(redact(error.stack ?? String(error))); process.exitCode = 1; }