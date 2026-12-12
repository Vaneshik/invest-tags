import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate } from '../src/portfolio/connections.mjs';

test('a paused profile retains only snapshots of accounts still connected', async () => {
  const profile = { ids: ['a', 'b'], history: [{ time: 1, balances: [100, 200], value: 300 }] };
  const paused = ids =>
    calculate(profile, {
      connections: [{ ids: ['a'], disabled: true }, { ids }],
      ids,
      missing: ['a'],
      nextNumber: 3,
    });
  assert.deepEqual((await paused(['b'])).history, profile.history);
  const changed = await paused(['c']);
  assert.equal(changed.paused, true);
  assert.deepEqual(changed.ids, ['a', 'c']);
  assert.deepEqual(changed.history, []);
  assert.deepEqual(changed.returns, [null, null]);
});
