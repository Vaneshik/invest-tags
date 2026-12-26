import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEmoji, messenger } from '../src/telegram/emoji.mjs';
import { createApp } from '../src/telegram/app.mjs';

const icons = new Map([
  ['🦆', '5285503702122146984'],
  ['📈', '12'],
  ['📉', '13'],
  ['🎟', '14'],
  ['💰', '15'],
  ['❓', '16'],
]);

test('packs are optional, resolved by base emoji and keep string identifiers', async () => {
  let calls = 0;
  const tg = async (method, { name }) => {
    calls++;
    assert.equal(method, 'getStickerSet');
    assert.equal(name, 'Ducks');
    return {
      sticker_type: 'custom_emoji',
      stickers: [
        { emoji: '🦆', custom_emoji_id: icons.get('🦆') },
        { emoji: '💰', custom_emoji_id: '1">bad' },
        { emoji: '🎟️', custom_emoji_id: '14' },
      ],
    };
  };
  assert.equal(await loadEmoji(tg, ''), undefined);
  const result = await loadEmoji(tg, 'Ducks');
  assert.equal(calls, 1);
  assert.equal(result.get('🦆'), icons.get('🦆'));
  assert.equal(result.get('🎟'), '14');
  assert.equal(result.size, 2);
});

test('news and home use pack icons without passing article HTML or decorating mini app links', async () => {
  const out = [];
  const tg = (method, body) => {
    assert.equal(method, 'sendMessage');
    out.push(body);
  };
  const app = createApp({
    db: { get: () => undefined },
    origin: 'https://example.org',
    chatId: '-1',
    tg,
    emoji: icons,
    news: async () => ({
      items: [{ title: 'Дивиденды <test>', source: 'Источник', url: 'https://example.com', time: 1 }],
    }),
  });
  const from = { id: 8 };
  await app.groupMessage({ from, chat: { type: 'supergroup', id: -1 }, message_id: 3, text: '/news' });
  assert.match(out[0].text, /^<tg-emoji emoji-id="5285503702122146984">🦆<\/tg-emoji>/);
  assert.match(out[0].text, /<tg-emoji emoji-id="15">💰<\/tg-emoji>/);
  assert.ok(out[0].text.includes('&lt;test&gt;'));
  await app.privateMessage({ from, chat: { type: 'private', id: 8 }, text: '/start' });
  assert.equal(out[1].entities[0].custom_emoji_id, icons.get('🦆'));
  const keys = out[1].reply_markup.inline_keyboard.flat();
  assert.ok(keys.some(k => k.web_app?.url));
  assert.equal(keys.find(k => k.callback_data === 'help').icon_custom_emoji_id, '16');
  assert.equal(out[1].protect_content, true);
});

test('expanded packs use the yellow duck on the home screen and the flying cash in news', async () => {
  const pack = new Map([...icons, ['🐤', '21'], ['💸', '34']]);
  const send = messenger((_, body) => body, pack);
  const home = await send(
    { text: 'Меню', reply_markup: { inline_keyboard: [[{ text: 'Домой', callback_data: 'home' }]] } },
    { icons: ['🦆'] }
  );
  assert.equal(home.text, '🐤 Меню');
  assert.equal(home.entities[0].custom_emoji_id, '21');
  assert.equal(home.reply_markup.inline_keyboard[0][0].icon_custom_emoji_id, '21');
  const news = await send(
    {},
    { issue: { items: [{ title: 'Дивиденды', source: 'Источник', url: 'https://example.com', time: 1 }] } }
  );
  assert.ok(news.text.includes('<tg-emoji emoji-id="21">🐤</tg-emoji>'));
  assert.ok(news.text.includes('<tg-emoji emoji-id="34">💸</tg-emoji>'));
  assert.equal(pack.get('🦆'), icons.get('🦆'));
});

test('percentage icons use UTF-16 offsets and leave unavailable periods alone', async () => {
  const send = messenger((_, body) => body, icons);
  const body = await send({ text: '30 дней — +2%\n365 дней — -1%' }, { icons: ['📈', '📉'] });
  assert.deepEqual(
    body.entities.map(e => body.text.slice(e.offset, e.offset + e.length)),
    ['📈', '📉']
  );
  const missing = await send({ text: '—\n-1%' }, { icons: [null, '📉'] });
  assert.equal(missing.text, '—\n📉 -1%');
  assert.equal(missing.entities[0].offset, 2);
});

test('a partial emoji pack never turns an inline edit into a new message', async () => {
  const calls = [];
  const send = messenger((method, body) => calls.push({ method, body }), icons);
  const message = {
    chat_id: 8,
    message_id: 31,
    text: 'Топ прогнозов',
    reply_markup: { inline_keyboard: [[{ text: 'Топ', callback_data: 'g:top:all:0' }]] },
  };
  await send(message, { icons: ['🏆'] });
  assert.deepEqual(calls, [{ method: 'editMessageText', body: message }]);
});

test('rejected game button icons fall back to an edit of the same protected menu', async () => {
  const calls = [];
  const send = messenger(
    (method, body) => {
      calls.push({ method, body });
      if (calls.length === 1) throw { status: 400 };
    },
    new Map([
      ['🏆', '42'],
      ['🔮', '43'],
    ])
  );
  const message = {
    chat_id: 8,
    message_id: 31,
    text: 'VT GAMBLING',
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Топ', callback_data: 'g:top:all:0' },
          { text: 'Ачивки', callback_data: 'g:card' },
        ],
      ],
    },
  };
  await send(message);
  assert.deepEqual(
    calls.map(x => x.method),
    ['editMessageText', 'editMessageText']
  );
  assert.deepEqual(
    calls[0].body.reply_markup.inline_keyboard[0].map(x => x.icon_custom_emoji_id),
    ['42', '43']
  );
  assert.deepEqual(calls[1].body, message);
  assert.ok(message.reply_markup.inline_keyboard[0].every(b => !b.icon_custom_emoji_id));
});

test('a rejected emoji falls back once, retaining private controls, without mutating the original', async () => {
  const payload = {
    text: 'Выплаты',
    protect_content: true,
    reply_markup: { inline_keyboard: [[{ text: 'Домой', callback_data: 'home' }]] },
  };
  const out = [];
  const send = messenger((_, body) => {
    out.push(body);
    if (out.length === 1) throw { status: 400 };
  }, icons);
  await send(payload, { icons: ['💰'] });
  assert.equal(out.length, 2);
  assert.equal(out[0].entities[0].custom_emoji_id, '15');
  assert.equal(out[1], payload);
  assert.equal(out[1].reply_markup.inline_keyboard[0][0].icon_custom_emoji_id, undefined);
  let calls = 0;
  const fail = messenger(() => {
    calls++;
    throw new Error('timeout');
  }, icons);
  await assert.rejects(fail(payload, { icons: ['💰'] }), /timeout/);
  assert.equal(calls, 1);
});
