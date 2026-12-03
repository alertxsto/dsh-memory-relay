import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { redact, withScratchWeb } from './m2/launch.mjs';

const prefix = '/api/dsh-memory/';

async function check({ request, http }) {
  const { id } = await request({ operation: 'create', alias: 'primary' });
  const expected = [1, 3, 5, 7];
  const reply = turn => JSON.stringify({
    memory: [{ target: 'memory', action: 'add', content: `Synthetic automatic fact ${turn}.` }],
    skill_candidates: [], summary: 'Synthetic automatic result',
  });
  await request({ operation: 'script-review', responses: expected.map(reply) });

  async function state() {
    const response = await http(prefix + 'state');
    assert.equal(response.status, 200);
    return response.json();
  }

  for (let turn = 1; turn <= 7; turn++) {
    const completed = await request({ operation: 'turn', alias: 'primary', marker: `M2 automatic review evidence ${turn}` });
    assert.equal(completed.reason, 'completed');
    if (!expected.includes(turn)) continue;
    const deadline = Date.now() + 3000;
    let latest;
    do {
      const current = await state();
      latest = current.review.recent.find(record => record.sessionId === id && record.turn === turn);
      if (latest) {
        assert.equal(latest.status, 'ok');
        assert.ok(current.stores.memory.text.includes(`Synthetic automatic fact ${turn}.`));
        break;
      }
      await delay(40);
    } while (Date.now() < deadline);
    assert.ok(latest, `automatic review did not finish for turn ${turn}`);
  }

  const current = await state();
  assert.deepEqual(current.review.recent.map(record => record.turn), [...expected].reverse());
  const { captured } = await request({ operation: 'captured-review' });
  assert.equal(captured.length, expected.length);
  for (const [index, turn] of expected.entries()) assert.ok(captured[index].payload[0].includes(`M2 automatic review evidence ${turn}`));
  console.log('Automatic review works without a manual trigger, respects cooldown, and continues after the fifth turn.');
}

try {
  await withScratchWeb(check, { memoryConfig: {
    reviewEnabled: true, reviewMode: 'automatic', reviewProvider: 'memory-m2-fixture', reviewModel: 'fixture',
    reviewCooldownTurns: 2, reviewMinChars: 10,
  } });
} catch (error) {
  console.error(redact(error.stack ?? String(error)));
  process.exitCode = 1;
}
