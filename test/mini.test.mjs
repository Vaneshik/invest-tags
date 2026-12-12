import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { telegramLaunch, miniButtons, publicOrigin, links } from '../src/web/mini.mjs';
import { web } from '../src/web/server.mjs';
import { confirmConnection } from '../src/telegram/messages.mjs';
import { registerMenu } from '../src/telegram/menu.mjs';

test('the configured domain matches the browser origin and rejects paths', () => {
  assert.equal(publicOrigin('Tags.Example.ORG'), 'https://tags.example.org');
  for (const name of [
    undefined,
    '',
    'https://tags.example.org',
    'tags.example.org/app',
    'example.org:8080',
  ]) {
    assert.throws(() => publicOrigin(name));
  }
});

const bot = '1:test-only';
const time = 1800000000;
function signed(overrides = {}, key = bot) {
  const values = {
    query_id: 'query-from-chat',
    user: JSON.stringify({ id: 42, first_name: 'А & Б + 1' }),
    auth_date: String(time),
    signature: 'fake-signed-field',
    ...overrides,
  };
  const text = Object.keys(values)
    .sort()
    .map(k => k + '=' + values[k])
    .join('\n');
  const signing = createHmac('sha256', 'WebAppData').update(key).digest();
  const hash = createHmac('sha256', signing).update(text).digest('hex');
  return new URLSearchParams({ ...values, hash }).toString();
}
test('accept a fresh Telegram launch once, verify all fields and require a human user', () => {
  let now = time * 1000;
  const identify = telegramLaunch(bot, () => now);
  const valid = signed();
  for (const raw of [
    undefined,
    'invalid',
    signed({}, '2:other'),
    signed({ auth_date: time - 301 }),
    signed({ auth_date: time + 45 }),
    signed({ user: 'not JSON' }),
    signed({ user: '{"id":42,"is_bot":true}' }),
    signed({ user: '{"id":"42"}' }),
    signed({ user: '{"id":-5}' }),
    valid + '&user=1',
    valid + '&hash=1',
    valid.replace('query-from-chat', 'other'),
    valid.replace('42', '41'),
  ])
    assert.equal(identify(raw), undefined);
  assert.equal(identify(valid), 42);
  assert.equal(identify(valid), undefined);
  now += 305000;
  assert.equal(identify(valid), undefined);
  assert.equal(identify(signed({ auth_date: time + 305 })), 42);
});
test('signed mini app launch binds a server-side edit and does not expose identity or init data', async t => {
  const pending = links(),
    origin = 'https://example.test';
  const slot = 'a'.repeat(24);
  let starts = 0,
    connections = 0;
  const server = web(
    origin,
    pending,
    async (id, tokens, action) => {
      assert.equal(id, 42);
      assert.deepEqual(tokens, ['mock-broker-marker']);
      assert.equal(action.ref, slot);
      connections++;
      return { count: 3, tokenCount: 1 };
    },
    'ExampleBot',
    undefined,
    {
      identify: telegramLaunch(bot, () => time * 1000),
      begin: async (id, ref) => {
        starts++;
        assert.equal(id, 42);
        assert.equal(ref, slot);
        const code = pending.issue(id, { mode: 'replace', ref });
        return { code, mode: 'replace', number: 3, first: false, group: 'Test group' };
      },
    }
  );
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const app = await fetch(base + '/app?slot=' + slot);
  assert.equal(app.status, 200);
  assert.equal(app.headers.get('x-frame-options'), null);
  assert.match(app.headers.get('content-security-policy'), /frame-ancestors https:\/\/web.telegram.org/);
  assert.equal((await fetch(base + '/')).headers.get('x-frame-options'), 'DENY');
  const send = (path, body) =>
    fetch(base + path, { method: 'POST', headers: { origin }, body: new URLSearchParams(body) });
  const init = signed();
  assert.equal((await send('/link', { code: 'b'.repeat(64), slot })).status, 401);
  assert.equal((await send('/link', { init: 'unsigned', slot })).status, 401);
  assert.equal((await send('/link', { init, slot: 'invalid' })).status, 400);
  const result = await (await send('/link', { init, slot })).json();
  assert.equal(result.number, 3);
  assert.equal(result.group, 'Test group');
  assert.ok(!JSON.stringify(result).includes('query-from-chat'));
  assert.ok(!('id' in result));
  assert.equal((await send('/link', { init, slot })).status, 401);
  const body = { code: result.code, consent: 'yes', token: 'mock-broker-marker' };
  const receipt = await send('/connect', body);
  assert.equal(receipt.status, 200);
  assert.doesNotMatch(await receipt.text(), /mock-broker-marker|query-from-chat/);
  assert.equal((await send('/connect', body)).status, 410);
  assert.equal(starts, 1);
  assert.equal(connections, 1);
});
test('only account editing buttons open a Mini App, menu error keeps slash commands', async t => {
  const noLog = t.mock.method(console, 'warn', () => {});
  const origin = 'https://example.test';
  const buttons = miniButtons(origin, [
    [
      { text: 'add', callback_data: 'add' },
      { text: 'other', callback_data: 'status' },
    ],
  ]);
  assert.equal(buttons[0][0].web_app.url, origin + '/app');
  assert.equal(buttons[0][1].callback_data, 'status');
  const commands = [];
  await registerMenu(async (name, payload) => {
    commands.push([name, payload]);
    if (payload.menu_button?.type === 'web_app') throw Object.assign(new Error(), { status: 400 });
  }, origin);
  assert.equal(commands[0][0], 'setMyCommands');
  assert.equal(commands.at(-1)[1].menu_button.type, 'commands');
  assert.equal(noLog.mock.callCount(), 1);
});

test('new links replace old links, expire, and carry the operation only on the server', () => {
  let now = 0;
  const store = links(() => now);
  const a = store.issue(11),
    b = store.issue(11, { mode: 'replace', ref: 'r' });
  assert.equal(store.consume(a), undefined);
  assert.deepEqual(store.consume(b).action, { mode: 'replace', ref: 'r' });
  assert.equal(store.consume(b), undefined);
  const c = store.issue(12);
  now = 600000;
  assert.equal(store.consume(c), undefined);
});

test('one-time form enforces origin, consent and no token reflection', async t => {
  const pending = links(),
    origin = 'https://example.org';
  const calls = [];
  const notifications = [];
  const server = web(
    origin,
    pending,
    async (id, token) => {
      calls.push([id, [...token]]);
      return confirmConnection(id, { ids: ['account-id'], history: [{ time: 0 }] }, async (target, text) =>
        notifications.push({ target, text })
      );
    },
    'ExampleBot'
  );
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const code = pending.issue(12);
  const url = 'http://127.0.0.1:' + server.address().port;
  const page = await fetch(url);
  assert.equal(page.headers.get('referrer-policy'), 'same-origin');
  assert.equal(page.headers.get('strict-transport-security'), 'max-age=31536000');
  await page.text();
  const send = (source, consent = 'yes', type = 'application/x-www-form-urlencoded') =>
    fetch(url + '/connect', {
      method: 'POST',
      headers: { origin: source, 'content-type': type },
      body: new URLSearchParams({ code, token: 'fake-token-only', consent }),
    });
  assert.equal((await send('https://other.invalid')).status, 403);
  assert.equal((await send('null')).status, 403);
  assert.equal((await send(origin, 'yes', 'text/plain')).status, 403);
  assert.equal((await send(origin, 'no')).status, 400);
  const res = await send(origin, 'yes', 'application/x-www-form-urlencoded; charset=UTF-8');
  assert.equal(res.status, 200);
  const receipt = await res.json();
  assert.equal(receipt.notified, true);
  assert.equal(receipt.count, 1);
  assert.equal(receipt.username, 'ExampleBot');
  assert.doesNotMatch(JSON.stringify([receipt, notifications]), /fake-token-only|account-id/);
  assert.equal((await send(origin)).status, 410);
  assert.deepEqual(calls, [[12, ['fake-token-only']]]);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].target, 12);
  assert.match(notifications[0].text, /подключены/);
});
