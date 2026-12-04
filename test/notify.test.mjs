import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNotifications } from '../lib/host/notify.js';

const record = (over = {}) => ({ ts:'2026-12-03T05:00:00.000Z', sessionId:'session-synthetic', turn:1,
  status:'ok', model:{provider:'fake',model:'fixture'}, durationMs:12, applied:{memoryAdded:1},
  staged:{memoryBatches:0}, result:'memory', jobId:'review-fixture', route:'fixed', toolCalls:1, reason:null,
  summary:'must-not-be-stored', error:null, ...over });

async function fixture(t) {
  const created = await mkdtemp(join(tmpdir(),'dsh-memory-notify-'));
  t.after(() => rm(created,{recursive:true,force:true}));
  const notify = createNotifications(created);
  return { notify, created };
}

test('logs bounded structured records and refuses model free text', async (t) => {
  const { notify, created } = await fixture(t);
  await notify.append(record());
  await notify.append(record({ status:'partial', applied:{memoryAdded:2}, staged:{skillCreates:1}, error:'RATE_LIMIT' }));
  const recent = await notify.recent();
  assert.equal(recent.length, 2);
  assert.equal(recent[0].error, 'RATE_LIMIT');
  assert.equal(recent[1].result, 'memory');
  assert.equal(recent[1].jobId, 'review-fixture');
  assert.equal(recent[1].toolCalls, 1);
  assert.equal(recent[1].model.provider, 'fake');
  const text = await readFile(join(created,'review.jsonl'),'utf8');
  assert.equal(text.trim().split('\n').length, 2);
  assert.ok(!text.includes('must-not-be-stored'));
  assert.equal((await stat(join(created,'review.jsonl'))).mode & 0o777, 0o600);
  for (const bad of [record({ status:'unknown' }), record({ error:'raw provider text' }),
    record({ result:'other' }), record({ reason:'raw provider text' }), record({ toolCalls:-1 }),
    record({ turn:-1 }), record({ model:'fake' }), record({ ts:'yesterday' })]) {
    await assert.rejects(notify.append(bad), { code:'memory/io' });
  }
});

test('cache fields are bounded and legacy records without them still parse', async (t) => {
  const { notify, created } = await fixture(t);
  const saved = await notify.append(record({ cacheReadTokens:42, cacheMiss:true }));
  assert.equal(saved.cacheReadTokens, 42);
  assert.equal(saved.cacheMiss, true);
  const zero = await notify.append(record({ turn:2, cacheReadTokens:0, cacheMiss:false }));
  assert.equal(zero.cacheReadTokens, 0);
  const bounded = await notify.append(record({ turn:3, cacheReadTokens:1_000_000, cacheMiss:false }));
  assert.equal(bounded.cacheReadTokens, 1_000_000);
  for (const bad of [record({ cacheReadTokens:-1 }), record({ cacheReadTokens:1.5 }),
    record({ cacheReadTokens:'9' }), record({ cacheReadTokens:1_000_001 }),
    record({ cacheMiss:'yes' }), record({ cacheMiss:null })]) {
    await assert.rejects(notify.append(bad), { code:'memory/io' });
  }
  const legacy = JSON.stringify(record({ turn:4 })) + '\n';
  await writeFile(join(created,'review.jsonl'), legacy, { mode:0o600 });
  const [old] = await notify.recent();
  assert.equal(old.turn, 4);
  assert.ok(!('cacheReadTokens' in old), 'legacy lines keep their original shape');
  assert.ok(!('cacheMiss' in old), 'legacy lines keep their original shape');
});

test('notification sequence advances durably and honors the high-water mark', async (t) => {
  const { notify, created } = await fixture(t);
  assert.deepEqual(await notify.latest(null), { seq:0, event:null });
  const first = await notify.publish({ applied:{memoryAdded:1}, staged:{} });
  assert.equal(first.seq, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(await notify.latest(0))), { seq:1, event:{ applied:{memoryAdded:1}, staged:{} } });
  assert.deepEqual(await notify.latest(1), { seq:1, event:null });
  const second = await notify.publish({ applied:{}, staged:{ memoryBatches:1 } });
  assert.equal(second.seq, 2);
  const persisted = JSON.parse(await readFile(join(created,'notify.json'),'utf8'));
  assert.equal(persisted.seq, 2);
  assert.deepEqual(persisted.event.staged, { memoryBatches:1 });
});

test('rotation keeps only the newest complete records and recovers from a corrupt log', async (t) => {
  const { notify, created } = await fixture(t);
  const line = JSON.stringify(record()) + '\n';
  await writeFile(join(created,'review.jsonl'), line.repeat(4000), { mode:0o600 });
  const size = (await stat(join(created,'review.jsonl'))).size;
  assert.ok(size > 512 * 1024);
  await notify.append(record({ turn:2 }));
  const after = (await readFile(join(created,'review.jsonl'),'utf8')).trim().split('\n');
  assert.ok(after.length <= 201, 'rotation must bound the retained records');
  assert.equal(JSON.parse(after.at(-1)).turn, 2);
  await writeFile(join(created,'review.jsonl'), 'not json\n' + line, { mode:0o600 });
  assert.equal((await notify.recent()).length, 1);
});
