import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { maintain } from '../src/storage/ops.mjs';
import { vault } from '../src/storage/vault.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'invest-ops-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = n => {
    const p = join(dir, n);
    mkdirSync(p);
    return p;
  };
  const data = folder('data'),
    secrets = folder('secrets'),
    out = folder('backup'),
    dest = folder('new');
  const key = randomBytes(32),
    next = randomBytes(32);
  writeFileSync(join(secrets, 'key'), key.toString('hex'));
  writeFileSync(join(secrets, 'next-key'), next.toString('hex'));
  const opts = { data, out, secrets, env: { CHAT_ID: '-42', OWNER_ID: '15' } };
  const db = vault(join(data, 'users.sqlite'), key, '-42');
  const record = { ids: ['only-test-account'], connections: [{ ref: 'a' }] };
  db.put(91, record, new Map([['a', 'secret-unit-only']]));
  db.close();
  return { opts, key, next, record, dest };
}
test('online backup is self-contained, private and restorable to a clean volume', async t => {
  const { opts, record, key, dest } = fixture(t);
  const primary = vault(join(opts.data, 'users.sqlite'), key, '-42');
  const name = await maintain('backup', opts);
  primary.close();
  const saved = join(opts.out, name);
  assert.deepEqual(readdirSync(saved).sort(), ['group-id', 'owner-id', 'users.sqlite']);
  const bytes = readFileSync(join(saved, 'users.sqlite'));
  for (const mark of [key, key.toString('hex'), 'secret-unit-only', 'only-test-account'])
    assert.ok(!bytes.includes(mark));
  if (process.platform !== 'win32') {
    assert.equal(statSync(saved).mode & 0o777, 0o700);
    for (const file of readdirSync(saved)) assert.equal(statSync(join(saved, file)).mode & 0o777, 0o600);
  }
  await assert.rejects(maintain('restore', { ...opts, out: saved }), /empty volume/);
  const restore = { ...opts, out: saved, data: dest, env: {} };
  await assert.rejects(maintain('restore', { ...restore, env: { CHAT_ID: '-5' } }), /differs/);
  assert.equal(await maintain('restore', restore), 'restored');
  assert.equal(await maintain('verify', restore), 'verified');
  const db = vault(join(dest, 'users.sqlite'), key, '-42');
  assert.deepEqual(db.get(91), record);
  assert.equal(db.credentials(91).get('a'), 'secret-unit-only');
  db.close();
});
test('offline key rotation verifies the new key and keeps data, no empty replacement on missing DB', async t => {
  const { opts, next, record, dest } = fixture(t);
  await assert.rejects(maintain('verify', { ...opts, data: dest }));
  assert.deepEqual(readdirSync(dest), []);
  assert.equal(await maintain('rotate', opts), 'rotated');
  await assert.rejects(maintain('verify', opts));
  writeFileSync(join(opts.secrets, 'key'), next.toString('hex'));
  assert.equal(await maintain('verify', opts), 'verified');
  await assert.rejects(maintain('rotate', opts), /new key/);
  const db = vault(join(opts.data, 'users.sqlite'), next, '-42');
  assert.deepEqual(db.get(91), record);
  db.close();
});
