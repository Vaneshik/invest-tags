import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setup } from '../src/telegram/setup.mjs';

const code = 'x'.repeat(32);
const link = {
  OWNER_LINK_HASH: createHash('sha256').update(code).digest('hex'),
  OWNER_LINK_EXPIRES: String(Date.now() + 3600000),
};
const start = (id = 42) => ({ chat: { id, type: 'private' }, from: { id }, text: '/start ' + code });
const cmd = (id = 42) => ({ chat: { id: -100, type: 'supergroup' }, from: { id }, text: '/setup' });
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'invest-setup-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const calls = [];
  const rights = { status: 'administrator', can_manage_tags: true };
  const tg = async (method, params) => {
    calls.push({ method, params });
    return rights;
  };
  return {
    calls,
    rights,
    open: (env = {}) => setup({ dir, me: { id: 123, username: 'ExampleBot' }, env, tg }),
  };
}
test('only the owner can bind a group, including after restart', async t => {
  const { open, calls } = fixture(t);
  const s = open(link);
  await s.handle(start());
  await s.handle(start(43));
  const next = open();
  await next.handle(cmd(43));
  assert.equal(next.group, '');
  await next.handle(cmd());
  assert.equal(next.group, '-100');
  assert.equal(open().group, '-100');
  await next.handle({ ...cmd(), chat: { type: 'group', id: -200 } });
  await next.handle(cmd());
  assert.equal(next.group, '-100');
  assert.equal(calls.filter(c => c.method === 'getChatMember').length, 1);
});
test('unverified, expired, forwarded or group links cannot claim owner', async t => {
  const { open, calls } = fixture(t);
  assert.throws(() => open());
  const s = open(link);
  await s.handle({ ...start(), text: '/start ' + code + 'y' });
  await s.handle({ ...start(), forward_origin: {} });
  await s.handle({ ...cmd(), text: start().text });
  await open({ ...link, OWNER_LINK_EXPIRES: '1' }).handle(start());
  await open(link).handle(cmd());
  assert.equal(
    calls.some(c => c.method === 'getChatMember'),
    false
  );
});
test('requires explicit owner command from personal account and bot tag rights', async t => {
  const { open, calls, rights } = fixture(t);
  const s = open({ OWNER_ID: '42' });
  for (const extra of [
    { sender_chat: {} },
    { forward_origin: {} },
    { text: '/setup@OtherBot' },
    { text: '/setup_old' },
    { text: '/setup something' },
  ])
    await s.handle({ ...cmd(), ...extra });
  assert.equal(calls.length, 0);
  rights.can_manage_tags = false;
  await s.handle(cmd());
  assert.equal(s.group, '');
  rights.can_manage_tags = true;
  await s.handle({ ...cmd(), text: '/setup@ExampleBot' });
  assert.equal(s.group, '-100');
});
test('explicit CHAT_ID still works and cannot be changed by link', async t => {
  const { open } = fixture(t);
  const s = open({ ...link, CHAT_ID: '-123' });
  await s.handle(start());
  await s.handle(cmd());
  assert.equal(s.group, '-123');
});

test('a saved owner and group cannot silently change on restart', async t => {
  const { open } = fixture(t);
  const s = open(link);
  await s.handle(start());
  await s.handle(cmd());
  assert.throws(() => open({ OWNER_ID: '99' }));
  assert.throws(() => open({ CHAT_ID: '-999' }));
  assert.equal(open({ OWNER_ID: '42', CHAT_ID: '-100' }).group, '-100');
});
