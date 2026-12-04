import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { redact, withScratchWeb } from './m2/launch.mjs';

const document = (name, body = 'Follow the synthetic exercise checklist.') =>
  `---\nname: ${name}\ndescription: Synthetic fixture procedure.\n---\n\n${body}\n`;

async function check({ request, http, scratch }) {
  const { id } = await request({ operation: 'create', alias: 'primary' });
  const userSkills = join(scratch, 'skills');
  const existing = 'fixture-shadow-update';
  const bundle = join(userSkills, existing);
  await mkdir(bundle, { recursive: true, mode: 0o700 });
  await writeFile(join(bundle, 'SKILL.md'), document(existing), { mode: 0o600 });
  await request({ operation: 'shadow-skill', name: existing });

  const api = (route, body) => http('/api/dsh-memory/' + route, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  let turn = 0;
  async function review(action, name) {
    const content = document(name, 'Apply the clarified synthetic checklist.');
    const responses = action === 'update' ? [
      { name: 'skill_read', args: { name } },
      { name: 'skill_update', args: { name, content, expectedHash: createHash('sha256').update(document(name)).digest('hex') } },
    ] : [{ name: 'skill_create', args: { name, content } }];
    await request({ operation: 'script-review', responses: [...responses, 'Nothing else to save'] });
    const completed = await request({ operation: 'turn', alias: 'primary', marker: `M2 skill shadow evidence ${++turn}` });
    assert.equal(completed.reason, 'completed');
    assert.equal((await api('review', { sessionId: id })).status, 202);
    const deadline = Date.now() + 3000;
    do {
      const state = await (await api('state')).json();
      const record = state.review.recent.find(row => row.sessionId === id && row.turn === turn);
      if (record && !state.review.active) {
        return { state, record, captured: (await request({ operation: 'captured-review' })).captured };
      }
      await delay(40);
    } while (Date.now() < deadline);
    assert.fail(`review did not finish for turn ${turn}`);
  }

  const shadowed = await review('update', existing);
  assert.ok(shadowed.captured[0].payload.some(text => text.includes('Synthetic higher-priority skill')));
  assert.equal(shadowed.record.status, 'failed');
  assert.equal(shadowed.record.result, 'none');
  assert.equal(shadowed.record.toolCalls, 2);
  assert.deepEqual(shadowed.state.pending, []);
  assert.equal(await readFile(join(bundle, 'SKILL.md'), 'utf8'), document(existing));

  const taken = 'fixture-shadow-taken';
  await request({ operation: 'shadow-skill', name: taken });
  const collision = await review('create', taken);
  assert.equal(collision.record.status, 'failed');
  assert.equal(collision.record.result, 'none');
  assert.equal(collision.record.toolCalls, 1);
  assert.deepEqual(collision.state.pending, []);

  const later = 'fixture-shadow-later';
  const queued = await review('create', later);
  assert.equal(queued.record.status, 'ok');
  assert.equal(queued.record.staged.skillCreates, 1);
  const pending = queued.state.pending.find(row => row.kind === 'skill');
  assert.ok(pending, 'an eligible skill proposal was not staged');
  await request({ operation: 'shadow-skill', name: later });
  assert.equal((await api('pending', { id: pending.id, action: 'approve' })).status, 409);
  assert.equal(await stat(join(userSkills, later)).catch(error => error.code), 'ENOENT');
  assert.equal((await api('pending', { id: pending.id, action: 'reject' })).status, 200);
  console.log('Review tools reject shadowed reads, updates, and reserved creates; approval rechecks the catalog.');
}

try {
  await withScratchWeb(check, { memoryConfig: {
    reviewEnabled: true, reviewConsentVersion: 'full-transcript-v1', reviewMode: 'manual',
    reviewProvider: 'memory-m2-fixture', reviewModel: 'fixture', reviewSkillsEnabled: true,
  } });
} catch (error) {
  console.error(redact(error.stack ?? String(error)));
  process.exitCode = 1;
}
