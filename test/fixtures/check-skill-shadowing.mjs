import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { redact, withScratchWeb } from './m2/launch.mjs';

const document = (name, body = 'Follow the synthetic exercise checklist.') =>
  `---\nname: ${name}\ndescription: Synthetic fixture procedure.\n---\n\n${body}\n`;
const analyze = (action, name) => JSON.stringify({ memory: [], skill_candidates: [{
  action, name, goal: 'Clarify the synthetic checklist.', ...(action === 'create' ? { description: 'Synthetic checklist.' } : {}),
}], summary: 'Synthetic fixture' });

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
  async function review(action, name, shouldAuthor) {
    const responses = [analyze(action, name)];
    if (shouldAuthor) responses.push(JSON.stringify({ content: document(name, 'Apply the clarified synthetic checklist.') }));
    await request({ operation: 'script-review', responses });
    const completed = await request({ operation: 'turn', alias: 'primary', marker: `M2 skill shadow evidence ${++turn}` });
    assert.equal(completed.reason, 'completed');
    assert.equal((await api('review', { sessionId: id })).status, 202);
    const deadline = Date.now() + 3000;
    do {
      const state = await (await api('state')).json();
      if (state.review.recent.some(record => record.sessionId === id && record.turn === turn)) {
        return { state, captured: (await request({ operation: 'captured-review' })).captured };
      }
      await delay(40);
    } while (Date.now() < deadline);
    assert.fail(`review did not finish for turn ${turn}`);
  }

  const shadowed = await review('update', existing, false);
  assert.match(shadowed.captured[0].payload[0], /Synthetic higher-priority skill/);
  assert.equal(shadowed.captured.length, 1, 'shadowed update reached the skill author');
  assert.deepEqual(shadowed.state.pending, []);
  assert.equal(await readFile(join(bundle, 'SKILL.md'), 'utf8'), document(existing));

  const taken = 'fixture-shadow-taken';
  await request({ operation: 'shadow-skill', name: taken });
  const collision = await review('create', taken, false);
  assert.equal(collision.captured.length, 1, 'a reserved name reached the skill author');
  assert.deepEqual(collision.state.pending, []);

  const later = 'fixture-shadow-later';
  const queued = await review('create', later, true);
  const pending = queued.state.pending.find(row => row.kind === 'skill');
  assert.ok(pending, 'an eligible skill proposal was not staged');
  await request({ operation: 'shadow-skill', name: later });
  assert.equal((await api('pending', { id: pending.id, action: 'approve' })).status, 409);
  assert.equal(await stat(join(userSkills, later)).catch(error => error.code), 'ENOENT');
  assert.equal((await api('pending', { id: pending.id, action: 'reject' })).status, 200);
  console.log('Shadowed updates and reserved creates never reach the author; approval rechecks the catalog.');
}

try {
  await withScratchWeb(check, { memoryConfig: {
    reviewEnabled: true, reviewProvider: 'memory-m2-fixture', reviewModel: 'fixture', reviewMode: 'manual',
    reviewSkillsEnabled: true, reviewMinChars: 10,
  } });
} catch (error) {
  console.error(redact(error.stack ?? String(error)));
  process.exitCode = 1;
}
