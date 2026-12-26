import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { links } from '../src/web/mini.mjs';
import { vault } from '../src/storage/vault.mjs';
import { createApp } from '../src/telegram/app.mjs';
import { commands, registerMenu, privateCommandMenu } from '../src/telegram/menu.mjs';
import { DAY } from '../src/portfolio/returns.mjs';
import { AccessError, ServiceError } from '../src/transport.mjs';
import { web } from '../src/web/server.mjs';
import { validateBatch } from '../src/portfolio/connections.mjs';
import { tokenMenu } from '../src/telegram/messages.mjs';
import { publicProfile } from '../src/quiz/views.mjs';
import { award } from '../src/quiz/score.mjs';

const A = 'unit-only-token-A',
  B = 'unit-only-token-B',
  AB = 'unit-only-token-AB',
  C = 'unit-only-token-C';
const cash = units => ({ currency: 'rub', units: String(units), nano: 0 });

function fixture(t, emoji, gameProfile) {
  const db = vault(':memory:', randomBytes(32), '-123');
  t.after(() => db.close());
  const pending = links();
  const messages = [],
    reads = [],
    member = { status: 'member', tag: '' },
    tags = [];
  const id = 91;
  const scope = new Map([
    [A, ['a']],
    [B, ['b']],
    [AB, ['b', 'a']],
    [C, ['c']],
  ]);
  const invalid = new Set();
  const offline = new Set();
  const unavailable = new Set();
  const tg = async (method, params) => {
    if (unavailable.has(method)) throw new Error('Temporary service error');
    if (method === 'getChatMember') return { ...member };
    if (method === 'getChat') return { title: 'Example' };
    if (method === 'setChatMemberTag') {
      tags.push(params.tag);
      member.tag = params.tag;
      return true;
    }
    if (method === 'answerCallbackQuery') return true;
    if (
      !['sendMessage', 'editMessageText'].includes(method) ||
      (params.chat_id !== id && params.chat_id !== '-123')
    )
      throw new Error('Unexpected public message');
    messages.push(params);
  };
  const makeClient = token => async (method, body) => {
    if (unavailable.has(method)) throw new ServiceError(503);
    if (offline.has(token)) throw new Error('offline');
    if (invalid.has(token)) throw new AccessError();
    const ids = scope.get(token) ?? [];
    if (method === 'GetAccounts')
      return {
        accounts: ids.map(account => ({
          id: account,
          type: account === 'b' ? 'ACCOUNT_TYPE_TINKOFF_IIS' : 'ACCOUNT_TYPE_TINKOFF',
          accessLevel: 'ACCOUNT_ACCESS_LEVEL_READ_ONLY',
        })),
      };
    const account = body.accountId;
    assert.ok(ids.includes(account));
    reads.push({ method, account });
    if (method === 'GetPortfolio') {
      const amount = cash({ a: 110, b: 1030, c: 200 }[account]);
      return {
        totalAmountPortfolio: amount,
        positions: [{ instrumentType: 'currency', ticker: 'RUB', currentPrice: cash(1), quantity: amount }],
      };
    }
    assert.equal(method, 'GetOperationsByCursor');
    const type = 'OPERATION_TYPE_' + (account === 'a' ? 'DIVIDEND' : 'COUPON');
    const items =
      account === 'c' || (body.operationTypes && !body.operationTypes.includes(type))
        ? []
        : [
            {
              type,
              id: 'reused-across-accounts',
              date: new Date(Date.now() - DAY).toISOString(),
              payment: cash(account === 'a' ? 10 : 30),
              state: 'OPERATION_STATE_EXECUTED',
            },
          ];
    return { items, hasNext: false };
  };
  const app = createApp({
    db,
    links: pending,
    origin: 'https://example.test',
    chatId: '-123',
    username: 'TestBot',
    gameProfile,
    emoji,
    tg,
    makeClient,
  });
  const chat = { id, type: 'private' };
  const command = text => app.privateMessage({ chat, from: { id }, text });
  const click = data => app.callback({ id: 'cb', from: { id }, message: { chat }, data });
  const last = () => messages.at(-1);
  const buttons = () => last().reply_markup.inline_keyboard.flat();
  const getCode = async ref => (await app.begin(id, ref)).code;
  const link = async ref => pending.consume(await getCode(ref)).action;
  const submit = async (tokens, ref) => app.connect(id, tokens, await link(ref));
  const due = () => {
    const old = db.get(id);
    db.put(id, { ...old, recalculate: true });
    return app.update(id);
  };
  return {
    id,
    db,
    pending,
    member,
    app,
    messages,
    tags,
    reads,
    scope,
    invalid,
    offline,
    unavailable,
    command,
    click,
    last,
    buttons,
    getCode,
    link,
    submit,
    due,
    makeClient,
  };
}

test('overlapping credentials use one route and one balance per account in both returns and income', async t => {
  const f = fixture(t);
  const receipt = await f.submit([A, AB, B]);
  assert.equal(receipt.tokenCount, 3);
  assert.equal(receipt.count, 2);
  assert.equal(receipt.overlap, 2);
  assert.deepEqual(receipt.values, ['+3.64%', '+3.64%']);
  assert.deepEqual(f.tags, ['М+3.6% Г+3.6%']);
  assert.deepEqual(
    f.reads.filter(r => r.method === 'GetPortfolio').map(r => r.account),
    ['a', 'b']
  );
  const data = f.db.get(f.id);
  assert.deepEqual(data.ids, ['a', 'b']);
  assert.equal(data.history[0].value, 1140);
  assert.deepEqual(data.history[0].balances, [110, 1030]);
  assert.equal(f.db.credentials(f.id).size, 3);
  await f.command('/income');
  assert.match(f.last().text, /Купоны — 30,00 ₽/);
  assert.match(f.last().text, /Дивиденды — 10,00 ₽/);
  await f.command('/tokens');
  assert.doesNotMatch(JSON.stringify([f.messages, data, receipt]), /unit-only-token/);
  assert.ok(f.messages.every(m => m.protect_content));
  assert.ok(f.buttons().every(b => b.web_app || Buffer.byteLength(b.callback_data) <= 64));
});

test('batch adds atomically, rejects duplicates, keeps active connections after temporary failure', async t => {
  const f = fixture(t);
  await f.submit([A]);
  const before = f.db.get(f.id);
  await assert.rejects(f.submit([B, 'not-a-token']), { code: 'access', index: 2 });
  await assert.rejects(f.submit([A]), { code: 'existing' });
  await assert.rejects(f.submit([B, B]), { code: 'duplicate', index: 2 });
  f.offline.add(B);
  await assert.rejects(f.submit([B]), { code: 'temporary', index: 1 });
  assert.deepEqual(f.db.get(f.id), before);
  assert.deepEqual([...f.db.credentials(f.id).values()], [A]);
  f.offline.clear();
  await f.submit([B]);
  assert.equal(f.db.get(f.id).ids.length, 2);
  await f.submit([C]);
  assert.deepEqual(f.db.get(f.id).ids, ['a', 'b', 'c']);
  assert.deepEqual(
    f.db.get(f.id).history.map(s => s.value),
    [1340]
  );
});

test('a revoked redundant token does not affect returns, missing coverage pauses the tag, replacement restores it', async t => {
  const f = fixture(t);
  await f.submit([A, AB]);
  f.invalid.add(A);
  await f.due();
  assert.equal(f.member.tag, 'М+3.6% Г+3.6%');
  assert.equal(f.db.credentials(f.id).size, 1);
  f.invalid.add(AB);
  await f.due();
  assert.equal(f.member.tag, '');
  assert.equal(f.db.get(f.id).paused, true);
  assert.equal(f.db.credentials(f.id).size, 0);
  await f.command('/income');
  assert.match(f.last().text, /Нет доступа/);
  f.invalid.delete(AB);
  const ref = f.db.get(f.id).connections[1].ref;
  await f.submit([AB], ref);
  assert.equal(f.member.tag, 'М+3.6% Г+3.6%');
  assert.notEqual(f.db.get(f.id).connections[1].ref, ref);
  assert.equal(f.db.get(f.id).connections[1].number, 2);
  await f.click('remove:' + ref);
  assert.match(f.last().text, /Список изменился/);
});
test('revoking a unique account prevents both a partial tag and partial income', async t => {
  const f = fixture(t);
  await f.submit([A, B]);
  f.invalid.add(B);
  await f.click('income');
  assert.equal(f.member.tag, '');
  assert.deepEqual([...f.db.credentials(f.id).values()], [A]);
  assert.match(f.last().text, /Нет доступа/);
  await f.submit([AB]);
  assert.equal(f.member.tag, 'М+3.6% Г+3.6%');
});

test('single removal requires confirmation, keeps valid history for the subset and clears the final secret', async t => {
  const f = fixture(t);
  await f.submit([A, B]);
  const data = f.db.get(f.id);
  const [a, b] = data.connections.map(c => c.ref);
  f.db.put(f.id, {
    ...data,
    history: [{ time: Date.now() - 30 * DAY, value: 1100, balances: [100, 1000] }, ...data.history],
  });
  await f.click('confirm:' + b);
  assert.equal(f.db.credentials(f.id).size, 2);
  await f.click('remove:' + b);
  await f.click(f.buttons()[0].callback_data);
  assert.deepEqual([...f.db.credentials(f.id).values()], [A]);
  const result = f.db.get(f.id);
  assert.equal(result.returns[0], 10);
  assert.deepEqual(result.history[0].balances, [100]);
  assert.equal(result.estimated[0], false);
  await f.click('remove:' + a);
  await f.click(f.buttons()[0].callback_data);
  assert.equal(f.db.credentials(f.id).size, 0);
  assert.equal(f.db.get(f.id), undefined);
  assert.equal(f.member.tag, '');
});

test('an offline broker does not block deletion and cannot publish a stale portfolio', async t => {
  const f = fixture(t);
  await f.submit([A, B]);
  const ref = f.db.get(f.id).connections[1].ref;
  f.offline.add(A);
  await f.click('remove:' + ref);
  await f.click(f.buttons()[0].callback_data);
  assert.equal(f.member.tag, '');
  assert.equal(f.db.get(f.id).recalculate, true);
  assert.deepEqual([...f.db.credentials(f.id).values()], [A]);
  f.offline.clear();
  await f.app.update(f.id);
  assert.equal(f.member.tag, 'М+10.0% Г+10.0%');
  await f.command('/disconnect');
  const confirm = f.buttons()[0].callback_data;
  await f.click('home');
  await f.click(confirm);
  assert.ok(f.db.get(f.id));
  await f.command('/disconnect');
  await f.click(f.buttons()[0].callback_data);
  assert.equal(f.db.credentials(f.id).size, 0);
  assert.equal(f.db.get(f.id), undefined);
});

test('membership, links, private callbacks and serialized updates are bound to one user', async t => {
  const f = fixture(t);
  await f.app.privateMessage({ chat: { id: -123, type: 'group' }, from: { id: 91 }, text: '/income' });
  await f.app.callback({ from: { id: 10 }, message: { chat: { id: 91, type: 'private' } }, data: 'add' });
  assert.equal(f.messages.length, 0);
  const action = await f.link();
  f.member.status = 'left';
  await assert.rejects(f.app.connect(f.id, [A], action), { code: 'membership' });
  f.member.status = 'member';
  await f.submit([A]);
  const edit = await f.link();
  const results = await Promise.allSettled([f.app.connect(f.id, [B], edit), f.app.connect(f.id, [C], edit)]);
  assert.deepEqual(
    results.map(r => r.status),
    ['fulfilled', 'rejected']
  );
  assert.equal(results[1].reason.code, 'stale');
  await f.command('/connect');
  const code = await f.getCode();
  await f.app.leave(f.id);
  assert.equal(f.db.get(f.id), undefined);
  assert.equal(f.pending.peek(code), undefined);
});

test('global Telegram command hints and start menu actions are available without BotFather', async t => {
  const calls = [];
  await registerMenu(async (m, b) => calls.push([m, b]));
  assert.equal(calls[0][1].scope.type, 'all_private_chats');
  assert.deepEqual(calls[1][1].menu_button, { type: 'commands' });
  assert.equal(calls[0][1].commands[0].command, 'info');
  assert.deepEqual(calls[2][1], { ...calls[0][1], language_code: 'ru' });
  const f = fixture(t);
  for (const { command } of commands) await f.command('/' + command);
  await f.command('/start');
  assert.equal(f.buttons().find(b => b.web_app).web_app.url, 'https://example.test/app');
  await f.click('guide');
  assert.match(f.last().text, /Только чтение/);
  await f.submit([A]);
  await f.click('home');
  assert.deepEqual(
    f.buttons().map(b => b.callback_data),
    ['g:top:all:0', 'g:card', 'status', 'page:0']
  );
  await f.click('status');
  assert.match(f.last().text, /М\+10.0%/);
  const entries = Array.from({ length: 13 }, (_, i) => ({
    number: i + 1,
    added: Date.now(),
    ids: [],
    ref: String(i),
  }));
  assert.match(tokenMenu({ connections: entries }, 2).text, /№13/);
});
test('batches are bounded and the profile can grow beyond one batch', async t => {
  assert.throws(() => validateBatch(Array(11).fill(A), 'add'), { code: 'batch' });
  const f = fixture(t);
  const tokens = Array.from({ length: 12 }, (_, i) => 'access-unit-' + i);
  for (const token of tokens) f.scope.set(token, ['a']);
  await f.submit(tokens.slice(0, 10));
  await f.submit(tokens.slice(10));
  assert.equal(f.db.credentials(f.id).size, 12);
  assert.equal(f.db.get(f.id).ids.length, 1);
});

test('multi-token HTTP to Telegram integration never includes token values in responses or logs', async t => {
  const f = fixture(t);
  const log = [];
  t.mock.method(console, 'warn', (...args) => log.push(args));
  const origin = 'https://example.test';
  const server = web(origin, f.pending, f.app.connect, 'ExampleBot', undefined, {
    identify: init => (init === 'signed-test' ? f.id : undefined),
    begin: f.app.begin,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const replies = [];
  async function send(path, code, tokens = []) {
    const body = new URLSearchParams(path === '/link' ? { init: code } : { code, consent: 'yes' });
    for (const t of tokens) body.append('token', t);
    const res = await fetch(base + path, { method: 'POST', headers: { origin }, body });
    assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
    const result = await res.json();
    replies.push(result);
    return result;
  }
  await f.command('/connect');
  assert.ok((await send('/link', 'unsigned')).error);
  const session = await send('/link', 'signed-test');
  assert.ok(session.first);
  assert.equal(session.group, 'Example');
  const code = session.code;
  replies.pop(); // The one-time code is issued only in the authenticated launch reply.
  assert.equal((await send('/connect', code, [A, AB])).count, 2);
  assert.ok((await send('/connect', code, [A])).error);
  await f.command('/connect');
  f.offline.add(C);
  assert.ok((await send('/connect', await f.getCode(), [C])).error);
  assert.doesNotMatch(JSON.stringify([replies, f.messages, log]), /unit-only-token/);
  assert.ok(!JSON.stringify(replies).includes(code));
  assert.equal(f.db.credentials(f.id).size, 2);
});

test('a reduced account list on a still valid token pauses publication until covered again', async t => {
  const f = fixture(t);
  await f.submit([AB]);
  f.scope.set(AB, ['a']);
  await f.due();
  assert.ok(f.db.get(f.id).paused);
  assert.deepEqual(f.db.get(f.id).connections[0].unavailable, ['b']);
  assert.equal(f.member.tag, '');
  await f.command('/tokens');
  assert.match(f.last().text, /доступ сокращён/);
  await f.command('/income');
  assert.match(f.last().text, /Нет доступа/);
  await f.submit([B]);
  assert.ok(!f.db.get(f.id).paused);
  assert.equal(f.member.tag, 'М+3.6% Г+3.6%');
  f.scope.set(AB, ['a', 'b']);
  await f.due();
  assert.deepEqual(f.db.get(f.id).connections[0].unavailable, []);
});

test('a paused portfolio checks for restored access after fifteen minutes', async t => {
  let now = Date.parse('2026-12-11T22:00:00+03:00');
  t.mock.method(Date, 'now', () => now);
  const f = fixture(t);
  await f.submit([AB]);
  f.scope.set(AB, ['a']);
  now += DAY;
  await f.app.update(f.id);
  assert.equal(f.db.get(f.id).paused, true);
  assert.equal(f.member.tag, '');
  const pausedAt = now;
  now += 60_000;
  await f.app.update(f.id);
  assert.equal(f.db.get(f.id).checked, pausedAt);
  f.scope.set(AB, ['a', 'b']);
  now = pausedAt + 15 * 60_000 - 1;
  await f.app.update(f.id);
  assert.equal(f.db.get(f.id).checked, pausedAt);
  now++;
  await f.app.update(f.id);
  assert.equal(f.db.get(f.id).checked, now);
  assert.ok(!f.db.get(f.id).paused);
  assert.equal(f.member.tag, 'М+3.6% Г+3.6%');
});

test('confirmation buttons are single-use, independent of the token label', async t => {
  const f = fixture(t);
  await f.submit([A, B]);
  const ref = f.db.get(f.id).connections[0].ref;
  await f.click('remove:' + ref);
  const old = f.buttons()[0].callback_data;
  await f.click('page:0');
  await f.click('remove:' + ref);
  assert.notEqual(f.buttons()[0].callback_data, old);
  await f.click(old);
  assert.equal(f.db.credentials(f.id).size, 2);
});
test('add and replace use Telegram Mini App buttons without bearer links', async t => {
  const f = fixture(t);
  await f.command('/connect');
  assert.equal(f.buttons()[0].web_app.url, 'https://example.test/app');
  assert.ok(f.last().protect_content);
  assert.ok(!f.last().text.includes('https://'));
  await f.submit([A]);
  await f.command('/tokens');
  const ref = f.db.get(f.id).connections[0].ref;
  assert.equal(f.buttons()[0].web_app.url, 'https://example.test/app?slot=' + ref);
  assert.equal((await f.app.begin(f.id, ref)).mode, 'replace');
  await assert.rejects(f.app.begin(41, ref), { code: 'slot' });
  f.member.status = 'administrator';
  assert.equal((await f.app.begin(f.id)).mode, 'add');
});

test('a Telegram error is visible in the receipt and retried without another bank call', async t => {
  const f = fixture(t);
  f.unavailable.add('setChatMemberTag');
  const result = await f.submit([A, B]);
  assert.equal(result.tagPending, true);
  assert.equal(result.notified, true);
  assert.equal(f.db.credentials(f.id).size, 2);
  assert.match(f.last().text, /Обновление тега отложено/);
  const n = f.reads.length;
  f.unavailable.clear();
  await f.app.update(f.id);
  assert.equal(f.db.get(f.id).tagPending, undefined);
  assert.equal(f.reads.length, n);
  assert.equal(f.member.tag, 'М+3.6% Г+3.6%');
});

test('promotion clears the published tag locally and demotion restores it', async t => {
  const f = fixture(t);
  await f.submit([A]);
  const history = f.db.get(f.id).history;
  f.member.status = 'administrator';
  delete f.member.tag;
  await f.app.update(f.id);
  assert.equal(f.db.get(f.id).published, '');
  assert.deepEqual(f.tags, ['М+10.0% Г+10.0%']);
  assert.deepEqual(f.db.get(f.id).history, history);
  assert.equal(f.db.credentials(f.id).size, 1);
  await f.command('/status');
  assert.match(f.last().text, /админов и владельца.*profit/);
  f.member.status = 'member';
  await f.app.update(f.id);
  assert.equal(f.member.tag, 'М+10.0% Г+10.0%');
  assert.equal(f.db.get(f.id).published, f.member.tag);
});

test('a pending tag is not retried while the user is a group administrator', async t => {
  const f = fixture(t);
  f.unavailable.add('setChatMemberTag');
  await f.submit([A]);
  assert.equal(f.db.get(f.id).tagPending, true);
  f.unavailable.clear();
  f.member.status = 'administrator';
  await f.app.update(f.id);
  assert.equal(f.db.get(f.id).tagPending, undefined);
  assert.deepEqual(f.tags, []);
  f.member.status = 'member';
  await f.app.update(f.id);
  assert.equal(f.member.tag, 'М+10.0% Г+10.0%');
});

test('disconnect erases secrets before a deferred Telegram action and respects an unrelated tag', async t => {
  const f = fixture(t);
  await f.submit([A]);
  await f.command('/disconnect');
  f.unavailable.add('getChatMember');
  await f.click(f.buttons()[0].callback_data);
  assert.equal(f.db.credentials(f.id).size, 0);
  assert.deepEqual(f.db.get(f.id), { removing: true, published: 'М+10.0% Г+10.0%' });
  f.member.tag = 'Custom';
  f.unavailable.clear();
  await f.app.update(f.id);
  assert.equal(f.member.tag, 'Custom');
  assert.equal(f.db.get(f.id), undefined);
});
test('an outage cannot keep an outdated return published indefinitely', async t => {
  const f = fixture(t);
  await f.submit([A]);
  const data = f.db.get(f.id);
  data.history[0].time -= 2 * DAY;
  f.db.put(f.id, data);
  f.offline.add(A);
  await f.app.update(f.id);
  assert.equal(f.member.tag, '');
  assert.equal(f.db.credentials(f.id).size, 1);
  f.offline.clear();
  await f.app.update(f.id);
  assert.equal(f.member.tag, 'М+10.0% Г+10.0%');
});
test('custom emoji in group profit only reflect the two visible percentages', async t => {
  const f = fixture(t, new Map([['📈', '123']]));
  await f.submit([A]);
  await f.app.groupMessage({
    chat: { type: 'supergroup', id: -123 },
    from: { id: f.id },
    text: '/profit',
    message_id: 37,
  });
  const reply = f.last();
  assert.equal(reply.text, '📈 30 дней — +10.00%\n📈 365 дней — +10.00%');
  assert.deepEqual(
    reply.entities.map(e => e.custom_emoji_id),
    ['123', '123']
  );
  assert.equal(reply.protect_content, true);
  assert.equal(f.member.tag, 'М+10.0% Г+10.0%');
});

test('admins and owners can connect and share only their own percentages in the bound chat', async t => {
  const f = fixture(t);
  f.member.status = 'administrator';
  await f.command('/connect');
  assert.ok(f.buttons()[0].web_app);
  const receipt = await f.submit([A]);
  assert.equal(receipt.noTag, true);
  assert.match(f.last().text, /profit/);
  f.member.status = 'creator';
  await f.submit([B]);
  assert.deepEqual(f.tags, []);
  await f.command('/status');
  assert.match(f.last().text, /40,00.*₽/);
  const msg = {
    chat: { type: 'supergroup', id: -123 },
    from: { id: f.id },
    text: '/profit@TestBot',
    message_id: 37,
  };
  const n = f.messages.length;
  for (const extra of [
    { sender_chat: {} },
    { via_bot: {} },
    { forward_origin: {} },
    { text: '/profit @someone' },
    { text: '/profit@OtherBot' },
    { chat: { id: -124, type: 'group' } },
    { text: '/status' },
  ])
    await f.app.groupMessage({ ...msg, ...extra });
  assert.equal(f.messages.length, n);
  await f.app.groupMessage(msg);
  assert.equal(f.last().chat_id, '-123');
  assert.equal(f.last().reply_parameters.message_id, 37);
  assert.equal(f.last().text, '30 дней — +3.64%\n365 дней — +3.64%');
  const data = f.db.get(f.id);
  data.history.at(-1).time -= 2 * DAY;
  f.db.put(f.id, data);
  f.offline.add(A);
  await f.app.groupMessage({ ...msg, text: '/profit' });
  assert.doesNotMatch(f.last().text, /%|₽/);
  f.member.status = 'left';
  await f.app.groupMessage(msg);
  assert.equal(f.messages.length, n + 2);
});

test('profit hint is registered only for the configured chat', async () => {
  const calls = [];
  await registerMenu(async (m, b) => calls.push(b), '-123');
  assert.deepEqual(calls.at(-1), { ...calls[1], language_code: 'ru' });
  assert.deepEqual(calls[1].scope, { type: 'chat', chat_id: '-123' });
  assert.deepEqual(
    calls[1].commands.map(x => x.command),
    ['info', 'profit', 'quiz', 'top', 'badges']
  );
});
test('only TWR reaches a public message and tag, while private status keeps all metrics', async t => {
  const f = fixture(t);
  await f.submit([A]);
  const profile = f.db.get(f.id);
  const time = Date.now();
  profile.history.at(-1).time = time;
  profile.twr = [5.54, 6.68];
  profile.returns = [1.11, -7.63];
  profile.dailySum = [2.22, 10.16];
  profile.profits = [12, 123];
  f.db.put(f.id, profile);
  await f.app.update(f.id);
  assert.equal(f.tags.at(-1), 'М+5.5% Г+6.7%');
  await f.command('/status');
  for (const x of ['+5.54%', '+6.68%', '+1.11%', '-7.63%', '+2.22%', '+10.16%', '+12,00', '+123,00'])
    assert.ok(f.last().text.includes(x));
  const reads = f.reads.length;
  await f.app.groupMessage({
    chat: { id: -123, type: 'supergroup' },
    text: '/profit',
    message_id: 4,
    from: { id: f.id },
  });
  assert.equal(f.last().text, '30 дней — +10.00%\n365 дней — +10.00%');
  assert.ok(f.reads.length > reads);
  assert.equal(f.member.tag, 'М+10.0% Г+10.0%');
});
test('private profit bypasses the timer and preserves the last snapshot on bank failure', async t => {
  const f = fixture(t);
  await f.submit([A]);
  const count = f.reads.length;
  await f.command('/status');
  assert.equal(f.reads.length, count);
  await f.command('/profit');
  assert.ok(f.reads.length > count);
  assert.match(f.last().text, /Modified Dietz/);
  const old = f.db.get(f.id);
  assert.equal(old.history.length, 1);
  old.manualAt -= 60000;
  f.db.put(f.id, old);
  f.offline.add(A);
  await f.command('/profit');
  assert.match(f.last().text, /Не удалось обновить/);
  assert.deepEqual(f.db.get(f.id), old);
});

test('a broker outage keeps the last report with its original timestamp and a private diagnosis', async t => {
  let now = Date.parse('2026-12-20T08:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const f = fixture(t);
  await f.submit([A]);
  const first = f.db.get(f.id);
  const group = text =>
    f.app.groupMessage({ text, chat: { type: 'group', id: -123 }, from: { id: f.id }, message_id: 7 });
  f.unavailable.add('GetPortfolio');
  now += 16 * 60000;
  await f.app.update(f.id);
  const failed = f.db.get(f.id);
  assert.equal(failed.asOf, first.history[0].time);
  assert.equal(f.member.tag, first.published);
  await f.command('/status');
  assert.match(f.last().text, /Расчёт на .*11:00:00/);
  assert.match(f.last().text, /HTTP 503/);
  failed.issue.ticker = 'SECRET123';
  failed.issue.stage = 'interest';
  f.db.put(f.id, failed);
  await f.command('/status');
  assert.match(f.last().text, /SECRET123 · нет НКД/);
  await group('/info');
  assert.match(f.last().text, /11:00 МСК/);
  assert.doesNotMatch(f.last().text, /SECRET123|НКД|503|₽/);
  await group('/profit');
  assert.match(f.last().text, /\+10\.00%/);
  assert.doesNotMatch(f.last().text, /SECRET123|НКД|503|₽/);
  assert.equal(f.db.get(f.id).asOf, first.history[0].time);
  now += 16 * 60000;
  f.unavailable.clear();
  await f.app.update(f.id);
  await f.command('/status');
  assert.match(f.last().text, /Расчёт восстановлен.*503/);
  assert.equal(f.db.get(f.id).asOf, undefined);
  now += DAY;
  await f.command('/status');
  assert.doesNotMatch(f.last().text, /503/);
});

test('broker downtime cannot extend a stale tag or mask revoked access', async t => {
  let now = Date.parse('2026-12-20T08:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const f = fixture(t);
  await f.submit([A]);
  f.unavailable.add('GetAccounts');
  now += 25 * 3600000;
  await f.app.update(f.id);
  assert.ok(f.member.tag);
  now += 3600000;
  await f.app.update(f.id);
  assert.equal(f.member.tag, '');
  f.unavailable.clear();
  await f.app.update(f.id);
  assert.ok(f.member.tag);
  f.invalid.add(A);
  await f.command('/profit');
  assert.equal(f.member.tag, '');
  assert.equal(f.db.get(f.id).paused, true);
});

test('menu override is private, retries transient failures and skips repeat writes', async () => {
  const calls = [];
  const ensure = privateCommandMenu(async (method, body) => {
    assert.equal(method, 'setChatMenuButton');
    calls.push(body);
    if (calls.length === 1) throw Error('offline');
  });
  const m = { chat: { type: 'private', id: 10 }, from: { id: 10 }, text: '/badges' };
  await ensure({ ...m, chat: { type: 'group', id: -1 } });
  await ensure({ ...m, from: { id: 11 } });
  await ensure({ ...m, text: 'hello' });
  assert.equal(calls.length, 0);
  await ensure(m);
  await ensure(m);
  await ensure({ ...m, text: '/info' });
  assert.deepEqual(calls, Array(2).fill({ chat_id: 10, menu_button: { type: 'commands' } }));
});

test('private info shows the profile, calculation time and financial visibility without refreshing or posting', async t => {
  const f = fixture(t, undefined, () => [['🔮', 'BTC · Прогноз принят']]);
  await f.command('/info');
  assert.match(f.last().text, /BTC · Прогноз принят/);
  assert.match(f.last().text, /connect/);
  await f.submit([AB]);
  const n = f.reads.length;
  await f.command('/info@TestBot');
  assert.equal(f.last().chat_id, f.id);
  assert.equal(f.last().protect_content, true);
  assert.match(f.last().text, /30 дней — \+3.64%/);
  assert.match(f.last().text, /Расчёт · .*МСК/);
  assert.match(f.last().text, /ачивки в группе · скрыты/);
  assert.deepEqual(
    f.buttons().map(b => b.callback_data),
    ['g:top:all:0', 'g:card', 'g:money', 'home']
  );
  assert.equal(f.reads.length, n);
  const before = f.messages.length;
  await f.command('/info@OtherBot');
  await f.command('/info user');
  assert.equal(f.messages.length, before);
  await f.app.setInfoBadges(f.id, await f.app.accountAwards(f.id));
  await f.command('/info');
  assert.match(f.last().text, /ачивки в группе · включены/);
  assert.match(f.last().text, /Два источника/);
  assert.ok(f.messages.every(m => m.chat_id === f.id));
});

test('group info shows only the sender’s visible game record and cached TWR', async t => {
  const players = {};
  const f = fixture(
    t,
    new Map([
      ['🦆', '34'],
      ['📈', '25'],
    ]),
    id => publicProfile(players, id, Date.now())
  );
  const msg = {
    text: '/info@TestBot',
    from: { id: f.id, first_name: 'Саша' },
    chat: { id: -123, type: 'supergroup' },
    message_id: 7,
    is_topic_message: true,
    message_thread_id: 5,
    reply_to_message: { from: { id: 99 } },
  };
  for (let i = 0; i < 5; i++)
    award(
      players,
      {
        kind: 'rate',
        options: ['a', 'b', 'c'],
        close: Date.now(),
        votes: { [f.id]: { name: 'Саша', choice: 0 }, 99: { name: 'Другой', choice: 1 } },
      },
      0
    );
  await f.app.groupMessage(msg);
  assert.match(f.last().text, /№1 · \+10 очк\. · попаданий 5\/5/);
  assert.match(f.last().text, /Первый тик/);
  assert.match(f.last().text, /Хозяин стакана/);
  assert.doesNotMatch(f.last().text, /Другой|счет|токен|%/i);
  await f.submit([A]);
  const reads = f.reads.length;
  const tags = f.tags.length;
  const profile = f.db.get(f.id);
  profile.twr = [5.55, 9.99];
  profile.profits = [99999, 77777];
  profile.historyAwards = ['return'];
  f.db.put(f.id, profile);
  f.offline.add(A);
  await f.app.groupMessage(msg);
  assert.equal(f.last().message_thread_id, 5);
  assert.equal(f.last().reply_parameters.message_id, 7);
  assert.ok(f.last().protect_content);
  assert.match(f.last().text, /📈 30 дней — \+5.55%/);
  assert.match(f.last().text, /365 дней — \+9.99%/);
  assert.match(f.last().text, /Три зелёных/);
  assert.doesNotMatch(
    JSON.stringify(f.last()),
    /99999|77777|₽|Воскрешение|Двойной плюс|unit-only|Счетов|Другой/
  );
  assert.equal(f.reads.length, reads);
  assert.equal(f.tags.length, tags);
  players[f.id].hidden = true;
  await f.app.groupMessage({ ...msg, text: '/info' });
  assert.doesNotMatch(f.last().text, /Допуск|Батя|попаданий|очк\./);
  profile.history.at(-1).time -= 2 * DAY;
  f.db.put(f.id, profile);
  await f.app.groupMessage(msg);
  assert.doesNotMatch(f.last().text, /%|Саша|очк\./);
  const count = f.messages.length;
  for (const extra of [
    { text: '/info @other' },
    { text: '/info@OtherBot' },
    { sender_chat: {} },
    { forward_origin: {} },
    { chat: { type: 'group', id: -456 } },
  ])
    await f.app.groupMessage({ ...msg, ...extra });
  f.member.status = 'left';
  await f.app.groupMessage(msg);
  assert.equal(f.messages.length, count);
});

test('profit forces one refresh across group and DM, expires and invalidates on token changes', async t => {
  const f = fixture(t);
  await f.submit([A]);
  const msg = { text: '/profit', from: { id: f.id }, chat: { id: -123, type: 'supergroup' }, message_id: 3 };
  const count = () => f.reads.filter(r => r.method === 'GetPortfolio').length;
  const before = count();
  await Promise.all([f.command('/profit'), f.app.groupMessage(msg), f.command('/profit')]);
  assert.equal(count(), before + 1);
  const data = f.db.get(f.id);
  data.manualAt -= 60000;
  f.db.put(f.id, data);
  await f.app.groupMessage(msg);
  assert.equal(count(), before + 2);
  await f.submit([B], data.connections[0].ref);
  const replaced = count();
  await f.app.groupMessage(msg);
  assert.equal(count(), replaced + 1);
  assert.doesNotMatch(f.last().text, /10\.00%|₽|Modified/);
  f.member.status = 'left';
  const sent = f.messages.length;
  await f.app.groupMessage(msg);
  assert.equal(f.messages.length, sent);
  assert.equal(f.db.get(f.id), undefined);
});

test('financial badges are opt-in, refreshed with the portfolio and never published by profit', async t => {
  const f = fixture(t);
  const group = text =>
    f.app.groupMessage({
      text,
      chat: { type: 'supergroup', id: -123 },
      from: { id: f.id, first_name: 'Аня' },
      message_id: 7,
    });
  await f.submit([AB]);
  const first = await f.app.accountAwards(f.id);
  assert.ok(first.earned.includes('stipend'));
  await group('/info');
  assert.doesNotMatch(f.last().text, /Два источника|Купонщик/);
  assert.equal(await f.app.setInfoBadges(f.id, first), true);
  assert.equal(f.app.awardCurrent(f.id, first.revision), false);
  const reads = f.reads.length;
  await group('/info');
  assert.match(f.last().text, /Купонщик\nДва источника/);
  assert.doesNotMatch(f.last().text, /₽|токен|счет|unit-only|За 30 дней пришли/i);
  assert.equal(f.reads.length, reads);
  await group('/profit');
  assert.doesNotMatch(f.last().text, /Два источника|Купонщик/);
  assert.ok((await f.app.accountAwards(f.id)).shared);
  await f.due();
  await group('/info');
  assert.match(f.last().text, /Два источника/);
  const profile = f.db.get(f.id);
  profile.history.at(-1).time -= 2 * DAY;
  f.db.put(f.id, profile);
  await group('/info');
  assert.doesNotMatch(f.last().text, /Два источника|Купонщик/);
  assert.deepEqual(await f.app.accountAwards(f.id), { unavailable: true, shared: true });
  f.offline.add(AB);
  assert.equal(await f.app.setInfoBadges(f.id, null), true);
  assert.equal(f.db.get(f.id).infoBadges, undefined);
  f.offline.clear();
  await f.due();
  await group('/info');
  assert.doesNotMatch(f.last().text, /Два источника|Купонщик/);
});

test('a different token invalidates consent and any pending preview', async t => {
  const f = fixture(t);
  await f.submit([AB]);
  const first = await f.app.accountAwards(f.id);
  await f.app.setInfoBadges(f.id, first);
  await f.submit([A], f.db.get(f.id).connections[0].ref);
  assert.equal(f.db.get(f.id).infoBadges, undefined);
  assert.equal(await f.app.setInfoBadges(f.id, first), false);
  await f.app.leave(f.id);
  assert.equal(await f.app.setInfoBadges(f.id, first), false);
});

test('private navigation edits a protected message and opens actions for the chosen token', async t => {
  const f = fixture(t);
  await f.submit([A, B]);
  const click = (data, protectedMessage = true) =>
    f.app.callback({
      id: 'c',
      from: { id: f.id },
      message: {
        chat: { type: 'private', id: f.id },
        message_id: 97,
        from: { is_bot: true },
        has_protected_content: protectedMessage,
      },
      data,
    });
  for (const key of ['home', 'status', 'income', 'page:0']) {
    await click(key);
    assert.equal(f.last().message_id, 97);
    assert.equal(f.last().protect_content, undefined);
    assert.ok(f.buttons().length <= 4);
  }
  const ref = f.db.get(f.id).connections[1].ref;
  assert.equal(f.buttons()[1].callback_data, 'token:' + ref);
  await click('token:' + ref);
  assert.equal(f.buttons()[0].web_app.url, 'https://example.test/app?slot=' + ref);
  assert.equal(f.buttons()[1].callback_data, 'remove:' + ref);
  await click('home', false);
  assert.equal(f.last().message_id, undefined);
  assert.ok(f.last().protect_content);
});
