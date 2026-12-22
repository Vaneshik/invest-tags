import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { shortlist } from '../src/news/market.mjs';
import { createNews, render, summarize } from '../src/news/digest.mjs';
import { createApp } from '../src/telegram/app.mjs';
import { registerMenu } from '../src/telegram/menu.mjs';
import { sync } from '../src/news/sync.mjs';

const now = Date.parse('2026-12-22T13:00:00Z');
const row = {
  source: 'rbc',
  title: 'Акционеры компании утвердили дивиденды 12 рублей на акцию',
  url: 'https://www.rbc.ru/example?a=1&b=2',
  tickers: ['TEST'],
  published: new Date(now - 1000).toISOString(),
};
const feed = (...items) => ({ asOf: now, items });
const reply = events => ({
  ok: true,
  json: async () => ({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ events }) }] }],
  }),
});
const event = { id: 0, why: 'Размер выплаты уже утверждён акционерами.' };

test('only recent, material market stories and publisher links survive filtering', () => {
  const rows = [
    { ...row, title: 'Акции компании упали после заявления о дивидендах', url: 'https://rbc.ru/dup' },
    row,
    { ...row, source: 'telegram', url: 'https://t.me/xx' },
    { ...row, url: 'https://rbc.ru.example.org/1' },
    { ...row, url: 'https://bad@rbc.ru/1' },
    { ...row, url: 'javascript:alert(1)' },
    { ...row, published: new Date(now + 1).toISOString() },
    { ...row, published: new Date(now - 13 * 3600000).toISOString() },
    { ...row, title: 'Аналитики прогнозируют снижение ключевой ставки' },
    { ...row, title: 'Спортсмены России обсуждают санкции на соревнованиях' },
    { ...row, title: 'Индекс Мосбиржи вырос на 0,48%' },
    { ...row, title: 'Скидки на товары для дома по промокоду' },
  ];
  for (const bad of rows.slice(2)) assert.equal(shortlist(feed(bad), now).length, 0);
  const ranked = shortlist(feed(...rows), now);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].title, row.title);
  assert.throws(() => shortlist(feed(row), now + 16 * 60000));
  assert.match(render(ranked, now), /a=1&amp;b=2/);
  assert.match(render([], now), /не нашлось/);
});

test('a later resumption is visible next to a trading halt and a central bank decision', () => {
  const rows = [
    { ...row, title: 'Мосбиржа приостановила торги акциями компании', url: 'https://rbc.ru/1' },
    { ...row, title: 'Мосбиржа возобновила торги акциями компании', url: 'https://rbc.ru/2' },
    {
      ...row,
      source: 'cbr',
      tickers: [],
      title: 'Банк России сохранил ключевую ставку',
      url: 'https://cbr.ru/decision',
    },
  ];
  assert.equal(shortlist(feed(...rows), now).length, 3);
});

test('OpenAI receives only public fields, cannot invent IDs, numbers, links or markup', async () => {
  const items = shortlist(feed(row), now);
  const [picked] = await summarize(
    [{ ...items[0], unexpected: 'secret-data' }],
    'test-key',
    async (url, params) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(params.redirect, 'error');
      assert.equal(params.headers.Authorization, 'Bearer test-key');
      assert.doesNotMatch(params.body, /test-key|secret-data|rbc\.ru/);
      const body = JSON.parse(params.body);
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      assert.deepEqual(Object.keys(JSON.parse(body.input)[0]), ['id', 'source', 'title', 'time']);
      return reply([event]);
    }
  );
  assert.equal(picked.url, row.url);
  for (const events of [
    [event, event],
    [{ ...event, id: 9 }],
    [{ id: 0, why: '2 рубля' }],
    [{ id: 0, why: 'https://example.test' }],
    [{ id: 0, why: '<b>BUY</b>' }],
  ]) {
    await assert.rejects(summarize(items, 'test-key', async () => reply(events)));
  }
});

test('a repeated headline is kept as a link without a redundant AI explanation', async () => {
  const items = shortlist(feed(row), now);
  const [picked] = await summarize(items, 'test-key', async () =>
    reply([{ id: 0, why: 'Акционеры утвердили дивиденды.' }])
  );
  assert.equal(picked.why, '');
  assert.equal(picked.title, row.title);
  assert.doesNotMatch(render([picked], now), /ИИ ·/);
});

test('one shared digest, no key needed, persist the limit even on failure and restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'invest-news-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'feed.json'),
    keyFile = join(dir, 'openai');
  let time = now,
    calls = 0;
  const options = {
    file,
    keyFile,
    dir,
    now: () => time,
    request: async () => {
      calls++;
      if (calls === 2) throw new Error('offline');
      return reply([event]);
    },
  };
  writeFileSync(file, JSON.stringify(feed(row)));
  const plain = await createNews(options)();
  assert.match(plain, /дивиденды/);
  assert.equal(calls, 0);
  writeFileSync(keyFile, 'test-key');
  const news = createNews(options);
  const results = await Promise.all([news(), news(), news()]);
  assert.equal(calls, 1);
  for (const text of results) assert.ok(text.includes(event.why));
  assert.equal(await createNews(options)(), plain);
  time += 31 * 60000;
  await assert.rejects(news());
  writeFileSync(file, JSON.stringify({ ...feed(row), asOf: time }));
  assert.match(await news(), /дивиденды/);
  assert.match(await createNews(options)(), /дивиденды/);
  assert.equal(calls, 2);
});

test('private relay only accepts fresh bounded snapshots and preserves the previous file on failure', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'invest-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'market.json');
  const peer = '10.1.1.1';
  const text = JSON.stringify({ asOf: Date.now(), items: [row] });
  const response = body =>
    new Response(body, { headers: { 'Content-Length': String(Buffer.byteLength(body)) } });
  await sync(peer, path, async (url, options) => {
    assert.equal(url, 'http://10.1.1.1:18767/market.json');
    assert.equal(options.redirect, 'error');
    return response(text);
  });
  for (const host of ['8.8.8.8', '127.0.0.1', '10.1.1.1@example.org', '10.2.3.400'])
    await assert.rejects(
      sync(host, path, async () => response(text)),
      /private IPv4/
    );
  await assert.rejects(sync(peer, path, async () => response('{"asOf":0,"items":[]}')));
  await assert.rejects(sync(peer, path, async () => new Response(text)));
  assert.equal(readFileSync(path, 'utf8'), text);
});

test('news is shared, scoped to the group and its members and never reads a portfolio', async () => {
  const sent = [];
  let status = 'member';
  const tg = async (method, p) => (method === 'getChatMember' ? { status } : sent.push(p));
  const app = createApp({ chatId: '-1', username: 'Example', tg, news: async () => '<b>Рынок</b>' });
  const msg = {
    from: { id: 3 },
    chat: { id: -1, type: 'supergroup' },
    text: '/news@Example',
    message_id: 4,
    is_topic_message: true,
    message_thread_id: 7,
  };
  for (const extra of [
    { forward_origin: {} },
    { sender_chat: {} },
    { text: '/news@OtherBot' },
    { text: '/news SBER' },
    { chat: { id: -2, type: 'group' } },
  ])
    await app.groupMessage({ ...msg, ...extra });
  assert.equal(sent.length, 0);
  await app.groupMessage(msg);
  assert.equal(sent[0].message_thread_id, 7);
  assert.equal(sent[0].parse_mode, 'HTML');
  assert.ok(sent[0].reply_markup.inline_keyboard.flat().some(b => b.url === 'https://t.me/cbrstocks'));
  const privateMsg = { from: msg.from, chat: { type: 'private', id: 3 }, text: '/news' };
  await app.privateMessage(privateMsg);
  assert.equal(sent[0].text, sent[1].text);
  status = 'left';
  await app.privateMessage(privateMsg);
  assert.match(sent[2].text, /участникам/);
  await registerMenu(tg, 'https://example.test', '-1', true);
  for (const menu of sent.slice(3, 5)) assert.ok(menu.commands.some(c => c.command === 'news'));
});
