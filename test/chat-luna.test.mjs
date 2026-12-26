import test from 'node:test';
import assert from 'node:assert/strict';
import { createLunaChat } from '../src/telegram/luna.mjs';
import { reactions } from '../src/luna/comedy.mjs';

const me = { id: 8, is_bot: true, username: 'TestBot' };
const group = '-10012',
  chat = { id: Number(group), type: 'supergroup' };
const user = { id: 1, first_name: 'PRIVATE_NAME', username: 'PRIVATE_USER' };
const message = (text, extra = {}) => ({
  message_id: 123,
  chat,
  from: user,
  text,
  sender_tag: 'PRIVATE_TAG',
  ...extra,
});
const joke = 'зелёная свеча оказалась кнопкой пополнения.';
function fixture(emoji) {
  const calls = [],
    out = [],
    alerts = [];
  const f = { calls, out, alerts, t: 100000, reply: joke };
  const tg = async (method, body) => {
    if (method === 'sendChatAction') return true;
    if (method === 'answerCallbackQuery') return alerts.push(body);
    assert.equal(method, 'sendMessage');
    out.push(body);
    if (f.fail && out.length === 1) throw Object.assign(new Error('telegram'), { status: f.fail });
    return { message_id: 700 + out.length };
  };
  const request = async (url, params) => {
    calls.push({ url, params, body: JSON.parse(params.body) });
    if (f.wait) await f.wait;
    if (f.offline) throw Error('connection');
    return {
      ok: true,
      json: async () => ({
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [{ type: 'output_text', text: JSON.stringify(f.card ?? { answer: f.reply }) }],
          },
        ],
      }),
    };
  };
  f.bot = createLunaChat({ tg, group, me, emoji, request, key: 'fake-key', now: () => f.t });
  f.ask = async m => {
    const accepted = f.bot.handle(m);
    await f.bot.drain();
    return accepted;
  };
  return f;
}

const pack = new Map(Object.values(reactions).map((icon, i) => [icon, '97000000000000000' + i]));

test('Hamster accepts article numbers, everyday purchases, percentages and ordinary questions', async () => {
  const examples = [
    ['Луна, ', 'коап рф 15.30 кинули че делать'],
    ['Хомяк, ', 'коап рф 15.30 кинули че делать'],
    ['Хомячок, ', 'что значит ст. 15.30 КоАП РФ?'],
    ['/hamster@TestBot ', 'ставка ЦБ 20% это много?'],
    ['/hamster ', 'почему акции упали на 10%?'],
    ['/luna ', 'я купил 3 кг яблок'],
    ['ХОМЯЧОК! ', 'что такое ИИС?'],
    ['Хомяк, ', 'что такое TWR и как он учитывает пополнения?'],
    ['Хомяк, ', 'какой год был 15 лет назад?'],
  ];
  for (const [prefix, question] of examples) {
    const f = fixture();
    f.reply = 'Уточни, какой документ пришёл по статье 15.30.';
    assert.ok(await f.ask(message(prefix + question)));
    assert.equal(f.calls.length, 1, question);
    const { body } = f.calls[0];
    assert.equal(body.store, false);
    assert.deepEqual(JSON.parse(body.input), { question });
    assert.match(body.instructions, /Ты Хомяк/);
    assert.doesNotMatch(body.instructions, /Ты Луна|в женском роде/);
    assert.equal(f.out[0].text, '🐹 ' + f.reply);
  }
});

test('numbers in my own message or the bot answer do not block a follow-up or loosen checks for peers', async () => {
  const f = fixture();
  const text = 'КоАП РФ 15.30';
  f.reply = text;
  await f.ask(message('Хомяк, какая статья?'));
  f.t += 6100;
  await f.ask(
    message('а что дальше?', {
      message_id: 124,
      reply_to_message: message(f.out[0].text, { message_id: 701, from: me, has_protected_content: true }),
    })
  );
  assert.deepEqual(JSON.parse(f.calls[1].body.input), { question: 'а что дальше?', context: text });
  f.t += 6100;
  await f.ask(message('/hamster', { message_id: 125, reply_to_message: message(text) }));
  assert.equal(JSON.parse(f.calls[2].body.input).context, text);
  assert.ok(!f.calls[2].params.body.includes('ownText'));
  f.t += 6100;
  await f.ask(
    message('/hamster', { message_id: 126, reply_to_message: message('12345', { from: { id: 345 } }) })
  );
  assert.equal(f.calls.length, 3);
});

test('old and new commands share one cooldown, controls and talismans', async () => {
  const f = fixture(pack);
  f.card = { duck: 'Слух из Пульса.', candle: 'Пробой отменили.', hamster: 'Отращиваю шерсть.' };
  await f.ask(message('/hamster@TestBot'));
  await f.ask(message('/luna', { message_id: 124 }));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.text.format.name, 'vt_charms');
  assert.match(f.out[0].text, /Хомячок, мем/);
  f.t += 6100;
  await f.ask(message('/luna', { message_id: 125 }));
  assert.equal(f.calls.length, 2);
  await f.ask(message('Хомячок режим', { message_id: 126 }));
  assert.match(f.out.at(-1).text, /Сам в разговоры/);
  assert.equal(f.calls.length, 2);
});

test('one text call selects a local trading emoji, with offsets in UTF-16 and no Telegram IDs in model input', async () => {
  assert.equal(pack.size, 16);
  for (const [mood, icon] of Object.entries(reactions)) {
    const f = fixture(pack);
    f.card = { answer: joke, mood };
    await f.ask(message('Хомяк, жги'));
    assert.equal(f.calls.length, 1);
    const { body, params } = f.calls[0];
    assert.ok(body.text.format.schema.required.includes('mood'));
    assert.ok(body.text.format.schema.properties.mood.enum.includes(mood));
    assert.doesNotMatch(params.body, /97000000000000000/);
    assert.equal(f.out.length, 1);
    const [post] = f.out;
    assert.equal(post.text, icon + ' ' + joke);
    assert.deepEqual(post.entities, [
      { type: 'custom_emoji', offset: 0, length: icon.length, custom_emoji_id: pack.get(icon) },
    ]);
    f.t += 6000;
    await f.ask(
      message('И что дальше?', {
        message_id: 124,
        reply_to_message: message(post.text, {
          message_id: 701,
          from: me,
          entities: post.entities,
          has_protected_content: true,
        }),
      })
    );
    assert.deepEqual(JSON.parse(f.calls[1].body.input), { question: 'И что дальше?', context: joke });
  }
});

test('custom charms keep their callbacks, with a plain retry only for a rejected message', async () => {
  const f = fixture(pack);
  f.fail = 400;
  f.card = { duck: 'Утка утащит плиту.', candle: 'Свеча в стакане.', hamster: 'Шерсть отрастёт.' };
  await f.ask(message('/hamster'));
  assert.equal(f.calls.length, 1);
  assert.equal(f.out.length, 2);
  const [send, plain] = f.out;
  assert.equal(send.entities[0].custom_emoji_id, pack.get('🐹'));
  assert.deepEqual(
    send.reply_markup.inline_keyboard[0],
    ['Утка', 'Свеча', 'Хомяк'].map((text, i) => ({
      text,
      callback_data: 'l:' + i,
      icon_custom_emoji_id: pack.get(['🐤', '🕯', '🐹'][i]),
    }))
  );
  assert.equal(plain.entities, undefined);
  assert.deepEqual(
    plain.reply_markup.inline_keyboard[0],
    ['🐤 Утка', '🕯 Свеча', '🐹 Хомяк'].map((text, i) => ({ text, callback_data: 'l:' + i }))
  );
  await f.bot.callback({
    id: 'cb',
    from: user,
    message: message(plain.text, { from: me, message_id: 702 }),
    data: 'l:2',
  });
  assert.match(f.alerts[0].text, /отрастёт/);
});

test('incomplete sets, invalid moods and ambiguous errors never inject IDs or duplicate messages', async () => {
  for (const mood of ['call', '__proto__', '970000000000000001']) {
    const f = fixture(new Map([['🐹', '92']]));
    f.card = { answer: joke, mood };
    f.fail = 503;
    await f.ask(message('Хомяк, жги'));
    assert.equal(f.out.length, 1);
    assert.equal(f.out[0].text, '🐹 ' + joke);
    assert.equal(f.out[0].entities[0].custom_emoji_id, '92');
  }
  const old = fixture(new Map([['🦆', '73']]));
  old.card = { answer: joke, mood: 'duck' };
  old.fail = 400;
  await old.ask(message('Хомяк, жги'));
  assert.equal(old.out.length, 1);
  assert.equal(old.out[0].entities, undefined);
});

test('Hamster ignores unrelated chat and never forwards identity, metadata and account reports', async () => {
  assert.equal(createLunaChat({ key: '' }), undefined);
  const f = fixture();
  for (const msg of [
    message('Когда там Хомячок?'),
    message('Хомячок сегодня на бирже'),
    message('Хомяк упал в воду'),
    message('/hamster@OtherBot'),
    message('@TestBot2 привет'),
    message('/status'),
    message('/info'),
    message('Хомяков'),
    message('/hamster', { chat: { id: 1, type: 'private' } }),
    message('/hamster', { chat: { ...chat, id: -111 } }),
    message('Хомяк, салют', { forward_origin: {} }),
    message('Хомяк, салют', { is_automatic_forward: true }),
    message('/hamster', { via_bot: me }),
    message('/hamster', { sender_chat: chat }),
    message('Хомяк!', { from: me }),
  ])
    assert.equal(await f.ask(msg), false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.out.length, 0);
  assert.ok(
    await f.ask(message('Хомяк, как там вечерка?', { message_thread_id: 22, is_topic_message: true }))
  );
  const [{ url, params, body }] = f.calls;
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(params.redirect, 'error');
  assert.equal(body.store, false);
  assert.deepEqual(JSON.parse(body.input), { question: 'как там вечерка?' });
  assert.doesNotMatch(params.body, /PRIVATE|fake-key|10012/);
  const [msg] = f.out;
  assert.equal(msg.chat_id, group);
  assert.equal(msg.text, '🐹 ' + joke);
  assert.equal(msg.message_thread_id, 22);
  assert.equal(msg.reply_parameters.message_id, 123);
  assert.equal(msg.protect_content, true);
});

test('casual calls without commas work, while similar words do not trigger a response', async () => {
  const f = fixture();
  for (const text of [
    'Хомяк горит',
    'Хомячок купил на хаях',
    'Хомяк кактус',
    'Хомяк приветов не шлёт',
    'Хомяк, которого побрили на бирже',
    'Хомяк, как и я, лысый',
    'Хомяки, жги',
    '/hamsterX',
  ])
    assert.equal(await f.ask(message(text)), false);
  f.reply = 'собери все стопы, пока стакан не опустел.';
  for (const [i, text] of [
    'хомяк жги',
    'Хомячок чё там?',
    'ХОМЯК привет!',
    'хомячок вкинь шутку',
    'Хомяк ты кто?',
  ].entries()) {
    f.t += 6000;
    assert.ok(await f.ask(message(text, { message_id: i + 1 })));
    assert.equal(JSON.parse(f.calls[i].body.input).question, text.slice(text.indexOf(' ') + 1));
    assert.equal(f.out.at(-1).text, '🐹 ' + f.reply);
  }
});

test('only explicit calls, a selected quote or a direct reply to an actual Hamster message give context', async () => {
  const f = fixture();
  const peer = message('Слева ЛИЧНОЕ. Отсечка вчера. Справа тоже ЛИЧНОЕ.', {
    message_id: 44,
    from: { id: 33 },
  });
  const call = message('/hamster@TestBot ну как?', {
    reply_to_message: peer,
    quote: { is_manual: true, text: 'Отсечка вчера.' },
  });
  assert.ok(await f.ask(call));
  assert.deepEqual(JSON.parse(f.calls[0].body.input), { question: 'ну как?', context: 'Отсечка вчера.' });
  assert.doesNotMatch(f.calls[0].params.body, /ЛИЧНОЕ|PRIVATE/);
  const reply = message(f.out[0].text, { message_id: 701, from: me });
  f.t += 6000;
  assert.ok(await f.ask(message('И что дальше?', { message_id: 124, reply_to_message: reply })));
  assert.deepEqual(JSON.parse(f.calls[1].body.input), { question: 'И что дальше?', context: joke });
  assert.equal(await f.ask(message('/profit', { message_id: 125, reply_to_message: reply })), false);
  f.t += 16 * 60000;
  assert.equal(await f.ask(message('Ну?', { message_id: 126, reply_to_message: reply })), false);
  assert.ok(await f.ask(message('@TestBot', { message_id: 127 })));
  assert.deepEqual(JSON.parse(f.calls[2].body.input), {});
});

test('a normal group reply sends only the immediate text, and only when called', async () => {
  const f = fixture();
  const peer = message('На вечерке опять утащили плиту из стакана.', {
    from: { id: 33, first_name: 'PRIVATE_NAME' },
    message_id: 44,
    reply_to_message: message('PRIVATE_PREVIOUS'),
    quote: { text: 'PRIVATE_QUOTE' },
  });
  assert.equal(await f.ask(message('и что?', { reply_to_message: peer })), false);
  assert.equal(f.calls.length, 0);
  assert.ok(await f.ask(message('Хомяк, оцени', { reply_to_message: peer })));
  assert.deepEqual(JSON.parse(f.calls[0].body.input), { question: 'оцени', context: peer.text });
  assert.doesNotMatch(f.calls[0].params.body, /PRIVATE/);
  f.t += 6000;
  assert.ok(await f.ask(message('/hamster', { reply_to_message: peer, message_id: 338 })));
  assert.equal(f.calls[1].body.text.format.name, 'vt_chat');
  assert.equal(JSON.parse(f.calls[1].body.input).context, peer.text);
});

test('secrets, links, financial posts and unsafe reply contexts stay local', async () => {
  const f = fixture();
  const other = message('Секрет', { from: { id: 22 } });
  const replies = [
    { ...other, text: 'Доход 3000 ₽' },
    { ...other, text: 't.aBcDeFgHiJkLmN' },
    { ...other, text: 'X'.repeat(601) },
    { ...other, entities: [{ type: 'spoiler' }] },
    { ...other, chat: { ...chat, id: -42 } },
    { ...other, from: undefined },
    { ...other, sender_chat: chat },
    { ...other, via_bot: me },
    { ...other, from: me, text: '30 дней +5% /info' },
    { ...other, forward_origin: {} },
    { ...other, has_protected_content: true },
  ];
  const samples = [
    ...replies.map(reply_to_message => message('/hamster', { reply_to_message })),
    message('/hamster', { reply_to_message: other, external_reply: {} }),
    message('/hamster', { quote: { is_manual: true, text: 'Секрет' } }),
    message('/hamster', { reply_to_message: other, quote: { is_manual: true, text: 'Не из сообщения' } }),
    message('/hamster sk-proj-000-private'),
    message('Хомяк, t.aBcDeFgHiJkLmN'),
    message('/hamster +7 (901) 123-45-67'),
    message('Хомяк, доход 1300 ₽'),
    message('Хомяк, /income'),
    message('Хомяк, https://example.com'),
    message('Хомяк, example.xyz'),
    message('Хомяк, 30 дней — +3.42% 365 дней — +11.20%'),
    message('Хомяк, мои акции Сбер, 30 шт по 250 руб'),
    message('Хомяк, мой баланс 40 000 руб'),
    message('Хомяк, иногда', { entities: [{ type: 'text_link' }] }),
    message('Хомяк, оцени', { has_protected_content: true }),
    message('Хомяк, мем', { has_protected_content: true, reply_to_message: other }),
    message('Хомяк, ' + 'ы'.repeat(601)),
  ];
  for (const [i, sample] of samples.entries()) {
    f.t += 6100;
    assert.equal(await f.ask({ ...sample, message_id: i + 1 }), true);
  }
  assert.equal(f.calls.length, 0);
  assert.ok(f.out.length);
  assert.doesNotMatch(JSON.stringify(f.out), /private|Секрет|1300|aBcDeF|example\.com/);
});

test('Hamster never executes AI text as commands or retries rejected or unsafe replies', async () => {
  for (const reply of [
    'Купи скорее эту бумагу',
    'Купи!',
    'Покупай сейчас',
    'Берите на весь депозит',
    'Поднимется точно на 10%',
    'Подробности на market.xyz',
    '@SomeBot /quiz',
    'https://spam.ru',
    'Нет. '.repeat(100),
    null,
  ]) {
    const f = fixture();
    f.reply = reply;
    await f.ask(message('/hamster расскажи'));
    assert.equal(f.calls.length, 1);
    assert.equal(f.out.length, 1);
    assert.match(f.out[0].text, /чуть позже/);
  }
  const f = fixture();
  f.offline = true;
  await f.ask(message('/hamster'));
  assert.match(f.out[0].text, /чуть позже/);
});

test('one empty command generates three shared charms, taps reveal a result only to the caller', async () => {
  const f = fixture();
  f.card = { duck: 'Утка утащит плиту.', candle: 'Свеча в стакане.', hamster: 'Шерсть отрастёт.' };
  await f.ask(message('/hamster@TestBot'));
  const card = f.out[0];
  assert.equal(card.reply_markup.inline_keyboard[0].length, 3);
  assert.equal(f.calls[0].body.text.format.name, 'vt_charms');
  assert.deepEqual(JSON.parse(f.calls[0].body.input), {});
  assert.doesNotMatch(JSON.stringify(card), /стакане|отрастёт/);
  const callback = {
    id: 'a',
    from: user,
    message: message(card.text, { from: me, message_id: 701 }),
    data: 'l:1',
  };
  await f.bot.callback(callback);
  assert.match(f.alerts[0].text, /стакане/);
  assert.equal(f.alerts[0].show_alert, true);
  for (const extra of [
    { data: 'l:4' },
    { message: message('wrong') },
    { from: me },
    { message: { ...callback.message, chat: { id: 123 } } },
  ]) {
    await f.bot.callback({ ...callback, ...extra });
    assert.doesNotMatch(f.alerts.at(-1).text, /стакане/);
  }
  f.t += 86400000;
  await f.bot.callback(callback);
  assert.match(f.alerts.at(-1).text, /закончилось/);
  assert.equal(f.out.length, 1);
  assert.equal(f.calls.length, 1);
});

test('one unsuitable fortune does not break the others or change their button numbers', async () => {
  const f = fixture(pack);
  f.card = { duck: 'Утка утащит плиту.', candle: 'https://example.test/hidden', hamster: 'Шерсть отрастёт.' };
  await f.ask(message('/hamster'));
  const [msg] = f.out;
  assert.deepEqual(
    msg.reply_markup.inline_keyboard[0].map(b => b.callback_data),
    ['l:0', 'l:2']
  );
  const tap = data =>
    f.bot.callback({ id: 'cb', from: user, message: message(msg.text, { from: me, message_id: 701 }), data });
  await tap('l:1');
  assert.match(f.alerts.at(-1).text, /закончилось/);
  await tap('l:2');
  assert.match(f.alerts.at(-1).text, /Шерсть/);
  assert.doesNotMatch(JSON.stringify({ msg, alerts: f.alerts }), /hidden|example/);
  assert.equal(f.calls.length, 1);
});

test('a result joke only gets public proof, never the clicked caption or player data', async () => {
  const f = fixture();
  f.bot.comment(message('PRIVATE_MARK', { from: me, caption: 'PRIVATE_NAME' }), 11, 'Сбер +0,12%');
  await f.bot.drain();
  assert.deepEqual(JSON.parse(f.calls[0].body.input), { result: 'Сбер +0,12%' });
  assert.doesNotMatch(f.calls[0].params.body, /PRIVATE/);
});

test('duplicate updates, fast taps and simultaneous questions cannot overload the API', async () => {
  const f = fixture();
  let release;
  f.wait = new Promise(r => {
    release = r;
  });
  for (const [i, id] of [
    [1, 1],
    [1, 1],
    [2, 1],
    [3, 2],
    [4, 3],
  ]) {
    f.bot.handle(message('/hamster', { message_id: i, from: { id } }));
  }
  assert.equal(f.calls.length, 2);
  release();
  await f.bot.drain();
  for (let i = 5; i < 25; i++) await f.ask(message('/hamster', { message_id: i, from: { id: i } }));
  assert.equal(f.calls.length, 12);
  f.t += 60001;
  await f.ask(message('/hamster', { message_id: 25 }));
  assert.equal(f.calls.length, 13);
});
