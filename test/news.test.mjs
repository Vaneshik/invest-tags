import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { headlines, shortlist } from '../src/news/market.mjs';
import { createNews, finalists, select, twoStage } from '../src/news/digest.mjs';
import { scoreBatch } from '../src/news/luna.mjs';
import { articleReader, extract } from '../src/news/articles.mjs';
import { newsView, spin } from '../src/telegram/news.mjs';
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
  assert.match(newsView({ items: ranked, asOf: now }).text, /a=1&amp;b=2/);
  assert.match(newsView({ items: [], asOf: now }).text, /не нашлось/);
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

const grades = scores => ({
  ok: true,
  json: async () => ({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(scores) }] }],
  }),
});
const folder = t => {
  const dir = mkdtempSync(join(tmpdir(), 'invest-luna-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('both stages send only public fields, never accept invented IDs, numbers, links or markup', async t => {
  const items = shortlist(feed(row), now);
  const [picked] = await twoStage([{ ...items[0], unexpected: 'secret-data' }], {
    key: 'test-key',
    dir: folder(t),
    at: now,
    request: async (url, params) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(params.redirect, 'error');
      assert.equal(params.headers.Authorization, 'Bearer test-key');
      assert.doesNotMatch(params.body, /test-key|secret-data|rbc\.ru/);
      const body = JSON.parse(params.body);
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      assert.deepEqual(Object.keys(JSON.parse(body.input)[0]), ['id', 'source', 'title', 'time']);
      return body.text.format.name === 'market_scores' ? grades({ 0: 90 }) : reply([event]);
    },
  });
  assert.equal(picked.url, row.url);
  for (const events of [
    [event, event],
    [{ ...event, id: 9 }],
    [{ id: 0, why: '2 рубля' }],
    [{ id: 0, why: 'https://example.test' }],
    [{ id: 0, why: '<b>BUY</b>' }],
  ]) {
    assert.throws(() => select(items, events));
  }
});

test('a repeated headline is kept as a link without a redundant AI explanation', async () => {
  const items = shortlist(feed(row), now);
  const [picked] = select(items, [{ id: 0, why: 'Акционеры утвердили дивиденды.' }]);
  assert.equal(select(items, [{ id: 0, why: 'Условия сделки не раскрыты.' }])[0].why, '');
  assert.equal(picked.why, '');
  assert.equal(picked.title, row.title);
  assert.doesNotMatch(newsView({ items: [picked], asOf: now }, true).text, /ИИ ·/);
});

test('rank previously excluded headlines without a ticker, preserve subheadings, deduplicate exact headlines', () => {
  const a = {
    ...row,
    title: 'Замороженный процент // Обсуждается мораторий по долгам компании',
    tickers: [],
  };
  const b = { ...row, title: 'Соглашение о продаже крупного пакета акций', tickers: [] };
  const halt = {
    ...row,
    title: 'О приостановке торгов ценными бумагами',
    source: 'moex',
    url: 'https://moex.com/n1',
    tickers: [],
  };
  const items = headlines(
    feed(
      a,
      b,
      { ...b, title: b.title.toLowerCase() },
      halt,
      { ...a, source: 'telegram' },
      { ...a, url: 'https://bad.example' }
    ),
    now
  );
  assert.deepEqual(
    items.map(x => x.title),
    [a.title, b.title, halt.title]
  );
  const h = { ...items[2], score: 10 };
  const top = finalists([...Array.from({ length: 105 }, () => ({ ...items[0], score: 90 })), h]);
  assert.equal(top.length, 100);
  assert.ok(top.includes(h));
});

test('score in batches and reuse scores across windows, including 0, without paying twice', async t => {
  const items = Array.from({ length: 204 }, (_, i) => ({
    source: 'РБК',
    time: now,
    title: 'Акции компании номер ' + i,
  }));
  const calls = [];
  const opts = {
    dir: folder(t),
    key: 'unit',
    at: now,
    request: async (_, params) => {
      const body = JSON.parse(params.body),
        data = JSON.parse(body.input);
      calls.push([body.text.format.name, data.length]);
      if (body.text.format.name === 'market_digest') return reply([event]);
      return grades(Object.fromEntries(data.map(x => [x.id, x.id === 1 ? 85 : 0])));
    },
  };
  const first = await twoStage(items, opts);
  assert.deepEqual(
    calls.map(x => x[1]),
    [100, 100, 4, 3]
  );
  assert.deepEqual(await twoStage(items, opts), first);
  assert.equal(calls.length, 4);
  await twoStage([...items.slice(1), { ...items[0], title: 'Новая публикация' }], {
    ...opts,
    at: now + 3600000,
  });
  assert.deepEqual(calls.slice(4), [['market_scores', 1]]);
});

test('reject incomplete and malformed scores, resume after a failed batch', async t => {
  const one = headlines(feed(row), now);
  for (const bad of [{}, { 0: -1 }, { 0: 101 }, { 0: 0.5 }, { 1: 80 }, { 0: 10, 1: 11 }, [95]])
    await assert.rejects(scoreBatch(one, 'test', async () => grades(bad)));
  const dir = folder(t),
    items = Array.from({ length: 101 }, (_, i) => ({ ...one[0], title: 'Новость ' + i }));
  const opts = {
    dir,
    at: now,
    key: 'test',
    request: async (_, p) => {
      const data = JSON.parse(JSON.parse(p.body).input);
      return grades(data.length === 1 ? {} : Object.fromEntries(data.map(x => [x.id, 0])));
    },
  };
  await assert.rejects(twoStage(items, opts));
  const seen = [];
  assert.deepEqual(
    await twoStage(items, {
      ...opts,
      request: async (_, p) => {
        seen.push(JSON.parse(JSON.parse(p.body).input).length);
        return grades({ 0: 1 });
      },
    }),
    []
  );
  assert.deepEqual(seen, [1]);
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
    readArticles: async () => [{ article: event.why }],
    now: () => time,
    request: async () => {
      calls++;
      if (calls === 1) return grades({ 0: 83 });
      if (calls === 3) throw new Error('offline');
      return reply([{ ...event, evidence: 1 }]);
    },
  };
  writeFileSync(file, JSON.stringify(feed(row)));
  const plain = await createNews(options)();
  assert.match(newsView(plain).text, /дивиденды/);
  assert.equal(calls, 0);
  writeFileSync(keyFile, 'test-key');
  const news = createNews(options);
  const results = await Promise.all([news(), news(), news()]);
  assert.equal(calls, 2);
  for (const issue of results) assert.ok(newsView(issue, true).text.includes(event.why));
  assert.deepEqual(await createNews(options)(), results[0]);
  time += 31 * 60000;
  await assert.rejects(news());
  writeFileSync(file, JSON.stringify({ ...feed(row, { ...row, title: 'Вторая новость' }), asOf: time }));
  assert.match(newsView(await news()).text, /дивиденды/);
  assert.match(newsView(await createNews(options)()).text, /дивиденды/);
  assert.equal(calls, 3);
});

test('only finalists are read, evidence is checked per article and never cached', async t => {
  const dir = folder(t);
  const items = ['Альфа', 'Бета', 'Гамма', 'Дельта'].map((name, i) => ({
    source: 'РБК',
    title: name + ' сообщила о дивидендах',
    time: now,
    url: row.url + i,
  }));
  const quote = 'На дивиденды направят 25,8 млн рублей.';
  let reads = 0;
  const options = {
    dir,
    at: now,
    key: 'unit',
    readArticles: async best => {
      reads++;
      assert.deepEqual(
        best.map(x => x.title),
        items.slice(0, 3).map(x => x.title)
      );
      return [
        { article: 'Текст статьи. ' + quote, extra: 'private' },
        { excerpt: 'Другой материал о компании.' },
        {},
      ];
    },
    request: async (_, p) => {
      const body = JSON.parse(p.body);
      const input = JSON.parse(body.input);
      if (body.text.format.name === 'market_scores') {
        assert.ok(input.every(i => !i.article && !i.excerpt));
        return grades({ 0: 90, 1: 85, 2: 80, 3: 20 });
      }
      assert.equal(input[0].article, '[1] Текст статьи. [2] ' + quote);
      assert.equal(input[1].excerpt, '[1] Другой материал о компании.');
      assert.doesNotMatch(body.input, /private|https:/);
      return reply([
        { id: 0, why: 'Общая сумма выплат — 25,8 млн рублей.', evidence: 2 },
        { id: 1, why: 'Выплатят 25,8 млн рублей.', evidence: 2 },
        { id: 2, why: 'Сделка закрыта.', evidence: 0 },
      ]);
    },
  };
  const first = await twoStage(items, options);
  assert.deepEqual(
    first.map(x => x.why),
    ['Общая сумма выплат — 25,8 млн рублей.', '', '']
  );
  assert.doesNotMatch(
    readFileSync(join(dir, 'news-final-v3.json'), 'utf8'),
    /На дивиденды|Текст статьи|https/
  );
  assert.deepEqual(await twoStage(items, { ...options, cachedOnly: true }), first);
  assert.equal(reads, 1);
  assert.equal(
    await twoStage([{ ...items[0], url: row.url + 'changed' }, ...items.slice(1)], {
      ...options,
      cachedOnly: true,
    }),
    undefined
  );
  const second = await twoStage([{ ...items[0], url: row.url + 'changed' }, ...items.slice(1)], {
    ...options,
    request: async () => reply([{ id: 0, why: 'Направят 75 млн рублей.', evidence: 2 }]),
  });
  assert.equal(second[0].why, '');
});

test('article reader uses fixed public paths, strips tracking, ignores comments and caches in memory', async () => {
  const text = 'Собрание одобрило выплату дивидендов. Реестр для участия в собрании эмитента уже закрыт.';
  const html =
    '<title>Новости компании</title><div class="topic bluid_123" tid="123"><div class="content">' +
    '<div>' +
    text +
    '</div><script>secret</script><div class="lock-card">footer</div></div></div><p>comment</p>';
  const urls = [];
  const read = articleReader(async (url, options) => {
    urls.push(url);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(Object.keys(options.headers), ['User-Agent']);
    return new Response(html, { headers: { 'content-type': 'text/html' } });
  });
  const inputs = [
    'https://smart-lab.ru/blog/123.php?utm_source=x#y',
    'http://smart-lab.ru/blog/123.php',
    'https://smart-lab.ru:444/blog/123.php',
    'https://user@smart-lab.ru/blog/123.php',
    'https://127.0.0.1/blog/123.php',
    'https://evil.smart-lab.ru/blog/123.php',
    'https://smart-lab.ru/admin',
    'https://smart-lab.ru.evil.org/blog/123.php',
  ].map(url => ({ title: 'Новости компании', url }));
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await read(inputs), [{ article: text }, ...inputs.slice(1).map(() => ({}))]);
  assert.deepEqual(urls, ['https://smart-lab.ru/blog/news/123.php']);
  assert.equal(extract('smart-lab.ru', html, 'Погода завтра'), undefined);
  assert.equal(
    extract(
      'www.bfm.ru',
      JSON.stringify({ articleBody: text, isAccessibleForFree: false }),
      'Собрание одобрило'
    ),
    undefined
  );
});

test('only article paragraphs, not related stories or page furniture, reach the model', () => {
  const lead =
    'Новости компании. Годовое собрание акционеров обсудит дивиденды по результатам отчётного года.';
  const examples = {
    'www.kommersant.ru': '<div class="doc-text-block__paragraph">' + lead + '</div>',
    'www.rbc.ru': '<meta itemProp="articleBody" content="' + lead + '"/>',
    'www.vedomosti.ru': '<script>' + JSON.stringify({ articleBody: lead }) + '</script>',
    'frankmedia.ru': '<div class="block block-core-paragraph svelte-1"><p>' + lead + '</p></div>',
    '1prime.ru': '<div itemprop="articleBody">' + lead + '</div>',
    'www.interfax.ru': '<article itemprop="articleBody"><h1>Title</h1><p>' + lead + '</p></article>',
    'www.banki.ru': '<div itemProp="articleBody"><p data-styled="true">' + lead + '</p><p>advert</p></div>',
  };
  for (const [host, page] of Object.entries(examples))
    assert.equal(extract(host, '<nav>menu</nav>' + page + '<p>more</p>', 'Новости компании'), lead, host);
});

test('an unreachable publisher cannot suppress another story, and oversized text is marked', async () => {
  const read = articleReader(async url => {
    if (url.includes('kommersant')) throw new Error('offline');
    if (url.includes('vedomosti'))
      return new Response('x'.repeat(2000001), { headers: { 'content-type': 'text/html' } });
    return new Response(
      '<script>' + JSON.stringify({ articleBody: 'Новости компании. '.repeat(2000) }) + '</script>',
      { headers: { 'content-type': 'text/html' } }
    );
  });
  const [a, b, c] = await read(
    [
      'www.kommersant.ru/doc/123',
      'www.bfm.ru/news/123',
      'www.vedomosti.ru/finance/news/2026/12/22/123-test',
    ].map(host => ({ title: 'Новости компании', url: 'https://' + host }))
  );
  assert.deepEqual(a, {});
  assert.equal(b.excerpt.length, 24000);
  assert.deepEqual(c, {});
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

test('news buttons edit only the original message and spin privately without fetching a new issue', async () => {
  const calls = [];
  let builds = 0;
  const chat = { id: -42, type: 'supergroup' };
  const tg = async (method, p) => {
    calls.push({ method, ...p });
    if (method === 'sendMessage') return { message_id: 5, chat };
  };
  const issue = {
    asOf: Date.now(),
    items: [
      {
        title: 'Акционеры утвердили дивиденды',
        why: 'Отсечка 29 декабря.',
        url: row.url,
        source: 'РБК',
        time: now,
      },
    ],
  };
  const app = createApp({
    chatId: '-42',
    tg,
    news: async () => {
      builds++;
      return issue;
    },
  });
  await app.groupMessage({ from: { id: 1 }, chat, message_id: 4, text: '/news' });
  const press = (data, overrides = {}) =>
    app.callback({ id: 'cb', from: { id: 2 }, message: { chat, message_id: 5 }, data, ...overrides });
  const brief = calls[0];
  assert.match(brief.text, /💸/);
  assert.doesNotMatch(brief.text, /РБК|декабря|ИИ ·/);
  await press('news:full');
  const full = calls.at(-1);
  assert.equal(full.method, 'editMessageText');
  assert.equal(full.message_id, 5);
  assert.equal(full.chat_id, chat.id);
  assert.match(full.text, /Отсечка 29 декабря/);
  assert.match(full.text, /РБК/);
  assert.equal(full.reply_markup.inline_keyboard[0][0].callback_data, 'news:short');
  await press('news:full');
  assert.equal(calls.at(-1).method, 'answerCallbackQuery');
  await press('news:short');
  assert.equal(calls.at(-1).text, brief.text);
  const n = calls.length;
  await press('news:spin');
  await press('news:spin');
  assert.equal(calls.length, n + 2);
  assert.notEqual(calls[n].text, calls[n + 1].text);
  for (const p of calls.slice(n)) {
    assert.equal(p.method, 'answerCallbackQuery');
    assert.equal(p.show_alert, true);
    assert.match(p.text, /Акционеры утвердили дивиденды/);
    assert.ok(p.text.length <= 200);
  }
  await press('news:full', { message: { chat: { id: -43, type: 'group' }, message_id: 5 } });
  assert.equal(calls.length, n + 2);
  await press('news:full', { message: { chat, message_id: 6 } });
  assert.match(calls.at(-1).text, /устарел/);
  issue.asOf -= 13 * 3600000;
  await press('news:spin');
  assert.match(calls.at(-1).text, /устарел/);
  assert.equal(builds, 1);
});

test('private news controls are bound to the recipient and do not route to portfolio controls', async () => {
  const calls = [];
  const chat = { type: 'private', id: 71 };
  const tg = async (method, p) => {
    calls.push(method);
    if (method === 'getChatMember') return { status: 'member' };
    if (method === 'sendMessage') return { chat, message_id: 77 };
  };
  const news = async () => ({ asOf: Date.now(), items: shortlist(feed(row), now) });
  const app = createApp({ chatId: '-1', news, tg });
  await app.privateMessage({ chat, from: { id: 71 }, text: '/news' });
  const press = id =>
    app.callback({ id: 'cb', message: { chat, message_id: 77 }, from: { id }, data: 'news:full' });
  await press(72);
  assert.equal(calls.at(-1), 'sendMessage');
  await press(71);
  assert.equal(calls.at(-1), 'editMessageText');
});

test('a short preview keeps the link and escapes HTML, even for long article titles', () => {
  const item = {
    url: row.url,
    source: 'РБК',
    time: now,
    why: 'Один & два',
    title: 'Процент // Суд & банк ' + 'слово '.repeat(35),
  };
  const issue = { items: [item], asOf: now };
  const brief = newsView(issue);
  const full = newsView(issue, true);
  assert.match(brief.text, /⚖️.*Суд &amp; банк.*…/);
  assert.doesNotMatch(brief.text, /Процент/);
  assert.match(full.text, /Процент .*Один &amp; два/s);
  assert.ok(spin([item]).text.length <= 200);
  const win = spin([item], undefined, () => 0);
  assert.match(win.text, /🦆  🦆  🦆/);
  assert.notEqual(spin([item], win.joke, () => 0).joke, win.joke);
  assert.equal(newsView({ items: [], asOf: now }).reply_markup, undefined);
});

test('news is shared, scoped to the group and its members and never reads a portfolio', async () => {
  const sent = [];
  let status = 'member';
  const tg = async (method, p) => (method === 'getChatMember' ? { status } : sent.push(p));
  const app = createApp({
    chatId: '-1',
    username: 'Example',
    tg,
    news: async () => ({ items: shortlist(feed(row), now), asOf: now }),
  });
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
  assert.deepEqual(
    sent[0].reply_markup.inline_keyboard.flat().map(b => b.callback_data),
    ['news:full', 'news:spin']
  );
  const privateMsg = { from: msg.from, chat: { type: 'private', id: 3 }, text: '/news' };
  await app.privateMessage(privateMsg);
  assert.equal(sent[0].text, sent[1].text);
  status = 'left';
  await app.privateMessage(privateMsg);
  assert.match(sent[2].text, /участникам/);
  await registerMenu(tg, 'https://example.test', '-1', true);
  for (const menu of sent.slice(3, 5)) assert.ok(menu.commands.some(c => c.command === 'news'));
});
