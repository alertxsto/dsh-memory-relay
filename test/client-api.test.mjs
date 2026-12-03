import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryApi } from '../src/client/api.js';
import { rebaseConfigDraft } from '../src/client/defaults.js';

const state = text => ({ available: true, stores: { memory: { enabled: true, text } } });

test('pending decision refresh starts after commit without waiting for a stale GET', async t => {
  const stale = Promise.withResolvers();
  const posted = Promise.withResolvers();
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (path, { method }) => {
    if (method === 'POST') return posted.promise;
    assert.match(path, /\/state$/);
    return ++reads === 1 ? stale.promise : Response.json(state('after'));
  });
  const api = createMemoryApi();
  t.after(() => api.dispose());
  const initial = api.refresh();
  const decision = api.decide('approve', 'synthetic');
  posted.resolve(Response.json({ applied: true }));
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 2);
    await decision;
    assert.equal(api.getSnapshot().state.stores.memory.text, 'after');
  } finally {
    stale.resolve(Response.json(state('before')));
    await Promise.all([initial, decision]);
  }
  assert.equal(api.getSnapshot().state.stores.memory.text, 'after');
});


test('draft keeps external changes to untouched fields and detects overlapping edits', () => {
  const edits = { limit: { from: 1000, value: 1200 } };
  assert.deepEqual(rebaseConfigDraft({ limit: 1000, approval: true }, edits), {
    draft: { limit: 1200, approval: true }, conflict: false,
  });
  assert.deepEqual(rebaseConfigDraft({ limit: 1100, approval: true }, edits), {
    draft: { limit: 1200, approval: true }, conflict: true,
  });
  assert.equal(rebaseConfigDraft({ limit: 1200 }, edits).conflict, false);
});