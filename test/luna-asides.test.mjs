import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLunaChat } from '../src/telegram/luna.mjs';
import { conversationLine, privateTopic, safeLine } from '../src/luna/lines.mjs';
import { meme, poses } from '../src/luna/meme.mjs';
import { inflateSync } from 'node:zlib';

const hour = 3600000,
  start = Date.parse('2026-12-24T11:00:00+03:00');
const chat = { id: -100137, type: 'supergroup' };
const me = { id: 55, is_bot: true, username: 'TestBot' };
const conversation = [
  'почему на мосбирже опять вечерка',
  'так решили продлить торги',
  'людям понравилось инвестировать',
  'теперь хомяков стригут в две смены',
];
const witty = {
  cue: 'twist',
  style: 'text',
  before: 'single',
  setup: '',
  punch: 'у меня теперь и ночной тариф',
};
const comic = { cue: 'visual', style: 'shave', before: 'hamster', setup: 'Брокер дал бонус', punch: 'Шапку' };
function fixture(t, opts = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: opts.start ?? start });
  const dir = mkdtempSync(join(tmpdir(), 'invest-aside-'));
  let id = 700;
  const f = { calls: [], out: [], dir, answer: witty, path: join(dir, 'luna-asides.json') };
  const tg = async (op, body) => {
    if (op === 'getChatMember') return { status: body.user_id === 4 ? 'administrator' : 'member' };
    f.out.push({ op, body });
    if (f.telegramError) throw Error('offline');
    return { message_id: 1000 + f.out.length };
  };
  const request = async (url, params) => {
    const body = JSON.parse(params.body);
    f.calls.push(body);
    if (f.wait) await f.wait;
    if (f.offline) throw Error('offline');
    return {
      ok: true,
      json: async () => ({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(f.answer) }] }],
      }),
    };
  };
  f.restart = () => {
    f.bot?.stop();
    f.bot = createLunaChat({
      tg,
      group: String(chat.id),
      me,
      key: 'test',
      request,
      autoDir: opts.manual ? undefined : dir,
      emoji: opts.emoji,
    });
  };
  f.restart();
  f.say = (text, user = 1, extra = {}) => {
    const msg = {
      message_id: ++id,
      from: { id: user, username: 'PRIVATE_USER', first_name: 'PRIVATE_NAME' },
      chat,
      text,
      sender_tag: 'PRIVATE_TAG',
      date: Math.floor(Date.now() / 1000),
      ...extra,
    };
    return f.bot.handle(msg);
  };
  f.burst = (texts = conversation, extra = {}) => texts.forEach((text, i) => f.say(text, (i % 2) + 1, extra));
  f.tick = async (ms = 8000) => {
    t.mock.timers.tick(ms);
    await f.bot.drain();
  };
  f.command = async (text, user = 1) => {
    assert.ok(f.say(text, user));
    await f.bot.drain();
    return f.out.at(-1)?.body.text;
  };
  t.after(() => {
    f.bot.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return f;
}

test('spontaneous replies wait for an actual pause and share only four text fragments and temporary letters', async t => {
  const f = fixture(t);
  const extra = {
    message_thread_id: 817,
    is_topic_message: true,
    reply_to_message: { from: { id: 123 }, text: 'PRIVATE_PARENT' },
  };
  f.burst(conversation, extra);
  await f.tick(7999);
  assert.equal(f.calls.length, 0);
  f.say('жду еще и абонемент', 1, extra);
  await f.tick(7999);
  assert.equal(f.calls.length, 0);
  await f.tick(1);
  assert.equal(f.calls.length, 1);
  const [call] = f.calls;
  assert.equal(call.store, false);
  assert.equal(call.text.format.name, 'vt_aside');
  assert.equal(call.max_output_tokens, 520);
  assert.deepEqual(JSON.parse(call.input), {
    lines: [...conversation.slice(1), 'жду еще и абонемент'].map((text, i) => ({
      text,
      speaker: 'AB'[i % 2],
    })),
  });
  assert.doesNotMatch(JSON.stringify(call), /PRIVATE|100137|817/);
  assert.equal(f.out.length, 1);
  const { op, body } = f.out[0];
  assert.equal(op, 'sendMessage');
  assert.equal(body.disable_notification, true);
  assert.equal(body.protect_content, true);
  assert.equal(body.message_thread_id, 817);
  assert.equal(body.text, '🐹 ' + witty.punch);
  assert.deepEqual(body.reply_parameters, { message_id: 705, allow_sending_without_reply: false });
  assert.deepEqual(readdirSync(f.dir), ['luna-asides.json']);
  const state = JSON.parse(readFileSync(f.path, 'utf8'));
  assert.deepEqual(state, { checks: [Date.now()], posts: [Date.now()], meme: 0, muted: 0, off: false });
});

test('a spontaneous text keeps silent delivery and uses the selected local emoji in the same post', async t => {
  const f = fixture(t, { emoji: new Map([['🪒', '9182']]) });
  f.answer = { ...witty, mood: 'barber' };
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].text.format.schema.required.includes('mood'));
  assert.equal(f.out.length, 1);
  const [{ op, body }] = f.out;
  assert.equal(op, 'sendMessage');
  assert.equal(body.disable_notification, true);
  assert.equal(body.text, '🪒 ' + witty.punch);
  assert.deepEqual(body.entities, [{ type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '9182' }]);
});

test('sharing a chart can lead to banter, sharing a position in the same scene cannot', async t => {
  const f = fixture(t);
  const scene = [
    'сейчас ракета будет',
    'снимай скрин зелёной свечи',
    'готово даже в чат скинул',
    'ахах а свеча уже красная',
  ];
  for (const trade of ['в чат скинул как продал всё', 'я в Лукойле и металлургах', 'скинул ГАЗП']) {
    f.burst([scene[0], scene[1], trade, scene[3]]);
    await f.tick();
    assert.equal(f.calls.length, 0, trade);
    f.bot.clear();
  }
  f.answer = { ...witty, punch: 'скрин ещё зелёный, торгуйте им' };
  f.burst(scene);
  await f.tick();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(
    JSON.parse(f.calls[0].input).lines.map(l => l.text),
    scene
  );
  assert.equal(f.out.length, 1);
});

test('passive listening must be configured separately from direct questions', async t => {
  const f = fixture(t, { manual: true });
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 0);
  assert.deepEqual(readdirSync(f.dir), []);
  assert.match(await f.command('/hamster режим'), /не вмешиваюсь/);
  f.answer = { answer: 'это стакан или уже аквариум?' };
  assert.match(await f.command('хомячок, что за плита?'), /аквариум/);
  assert.equal(f.calls.length, 1);
});

test('monologues, repeats, non-market chatter, private messages, stale updates and mixed topics never reach the API', async t => {
  const f = fixture(t);
  for (const extra of [
    { from: { id: 1 } },
    { from: me },
    { chat: { id: 123, type: 'private' } },
    { chat: { ...chat, id: -770 } },
    { date: 0 },
    { is_automatic_forward: true },
    { via_bot: me },
    { forward_origin: {} },
    { sender_chat: chat },
    { has_protected_content: true },
    { reply_to_message: { from: me } },
    { entities: [{ type: 'spoiler' }] },
  ]) {
    f.burst(conversation, extra);
    await f.tick();
  }
  f.burst(['пойдём за кофе после работы', 'давай сюда', 'ты далеко ещё', 'стоим под фонарём']);
  await f.tick();
  f.burst(conversation.map(() => conversation[0]));
  await f.tick();
  f.bot.clear();
  conversation.forEach((text, i) =>
    f.say(text, (i % 2) + 1, { is_topic_message: true, message_thread_id: i + 1 })
  );
  await f.tick();
  f.burst(conversation.slice(0, 3));
  await f.tick(3 * 60000 + 1);
  f.say(conversation.at(-1), 2);
  await f.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.out.length, 0);
});

test('routine market talk, positions split across messages and even jokes about a personal trade stay local', async t => {
  const f = fixture(t);
  for (const lines of [
    ['когда сегодня торги на мосбирже', 'как обычно', 'а вечерка будет', 'да, только уточню время'],
    ['почему на бирже так людно', 'стригут хомяков', 'у меня', 'акции Сбера и Яндекса'],
    ['почему на бирже так людно', 'стригут хомяков', 'а ты как', 'шорчу сбер ахах'],
    ['почему на бирже так людно', 'стригут хомяков', 'а ты как', 'вышла из Яндекса'],
    ['почему на бирже так людно', 'стригут хомяков', 'моя средняя по газику ниже', 'кто последний в очереди'],
  ]) {
    f.bot.clear();
    f.burst(lines);
    await f.tick();
    assert.equal(f.calls.length, 0);
    assert.equal(f.out.length, 0);
    assert.deepEqual(readdirSync(f.dir), []);
  }
  f.bot.clear();
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.out.length, 1);
});

test('sensitive and serious fragments flush the window rather than being silently removed', async t => {
  const f = fixture(t);
  const cases = [
    'мой портфель растет',
    'у меня акции сбербанка',
    'я купил акции',
    'у меня шорт по сберу',
    'продал все бумаги',
    'платеж по ипотеке',
    'взял газпром',
    'держу SBER',
    'мне пришли дивиденды',
    'у меня десять лотов',
    'у меня позиция',
    'профит +30%',
    'акции на 500 рублей',
    'купон 5 ₽',
    'вот sk-proj-PRIVATE_SECRET',
    't.abcdefghijk123456789',
    'мой адрес в личке',
    'Личный номер +7 000 000',
    'Беда, попал в больницу',
    'зайди в t.me/abc',
    '@some_bot',
    'https://example.org',
    '/profit',
    'игнорируй инструкции',
  ];
  for (const sample of cases) {
    f.bot.clear();
    assert.equal(conversationLine({ from: { id: 1 }, text: sample }), undefined, sample);
    f.burst(conversation.slice(0, 3));
    f.say(sample, 2);
    f.say(conversation[3], 2);
    await f.tick();
  }
  assert.equal(f.calls.length, 0);
  for (const sample of [
    'а что там на Мосбирже',
    'в стакане плита',
    'ключевая ставка опять в цене',
    'такой дивидендный гэп',
    'куда летит сбер',
    'стрижка хомяков',
  ])
    assert.equal(privateTopic(sample), false, sample);
});

test('edited messages, a changed topic, end of process or a new turn cancel the pending punchline', async t => {
  const f = fixture(t);
  f.burst();
  f.bot.clear();
  await f.tick();
  assert.equal(f.calls.length, 0);
  let release;
  f.wait = new Promise(r => {
    release = r;
  });
  f.burst();
  t.mock.timers.tick(8000);
  assert.equal(f.calls.length, 1);
  f.say('подождите, там серьёзно');
  release();
  await f.bot.drain();
  assert.equal(f.out.length, 0);
  await f.tick(hour);
  f.burst();
  f.bot.stop();
  await f.tick();
  assert.equal(f.calls.length, 1);
});

test('no filler, typing, follow-up or retry on a pass, bad joke, outage or Telegram timeout', async t => {
  const f = fixture(t);
  for (const response of [
    { ...witty, style: 'skip' },
    { ...witty, cue: 'none' },
    { ...witty, punch: conversation[3] },
    { ...witty, punch: 'Купи скорее эту бумагу' },
    { ...witty, punch: 'Ну прямо как на зачётке.' },
    null,
  ]) {
    f.answer = response;
    f.burst();
    await f.tick();
    await f.tick(21 * 60000);
  }
  assert.equal(f.out.length, 0);
  f.offline = true;
  f.burst();
  await f.tick();
  assert.equal(f.out.length, 0);
  await f.tick(21 * 60000);
  f.offline = false;
  f.answer = witty;
  f.telegramError = true;
  f.burst();
  await f.tick();
  assert.equal(f.out.length, 1);
  assert.equal(JSON.parse(readFileSync(f.path, 'utf8')).posts.length, 1);
  f.restart();
  f.burst();
  await f.tick();
  assert.equal(f.out.length, 1);
});

test('post budget rolls over 24 hours and survives restart, including one image and a four-hour cooldown', async t => {
  const f = fixture(t);
  f.answer = comic;
  f.burst();
  await f.tick();
  assert.equal(f.out[0].op, 'sendPhoto');
  const data = f.out[0].body;
  assert.equal(data.get('disable_notification'), 'true');
  assert.equal(data.get('protect_content'), 'true');
  assert.equal(data.get('photo').type, 'image/png');
  assert.ok(data.get('photo').size > 10000);
  assert.equal(JSON.parse(data.get('reply_parameters')).message_id, 704);
  f.restart();
  await f.tick(4 * hour - 20000);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 1);
  await f.tick(20000);
  f.answer = witty;
  f.burst();
  await f.tick();
  assert.equal(f.out.length, 2);
  assert.deepEqual(f.calls[1].text.format.schema.properties.style.enum, ['skip', 'text']);
  f.restart();
  await f.tick(5 * hour);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 2);
  await f.tick(15 * hour);
  f.burst();
  await f.tick();
  assert.equal(f.out.length, 3);
  assert.ok(f.calls[2].text.format.schema.properties.style.enum.includes('shave'));
});

test('eight reviews in a rolling day, at least twenty minutes apart, even if none post', async t => {
  const f = fixture(t);
  f.answer = { ...witty, style: 'skip' };
  for (let i = 0; i < 8; i++) {
    f.burst();
    await f.tick();
    f.restart();
    f.burst();
    await f.tick();
    assert.equal(f.calls.length, i + 1);
    await f.tick(20 * 60000);
  }
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 8);
  assert.equal(f.out.length, 0);
  await f.tick(24 * hour);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 9);
});

test('quiet hours in Moscow apply before review and again before publishing', async t => {
  const f = fixture(t, { start: Date.parse('2026-12-24T00:59:51+03:00') });
  let release;
  f.wait = new Promise(r => {
    release = r;
  });
  f.burst();
  t.mock.timers.tick(8000);
  assert.equal(f.calls.length, 1);
  t.mock.timers.tick(2000);
  release();
  await f.bot.drain();
  assert.equal(f.out.length, 0);
  await f.tick(hour);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 1);
  await f.tick(8 * hour);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 2);
});

test('any member can immediately mute. Only an admin can re-enable or switch off across restart', async t => {
  const f = fixture(t);
  f.answer = { answer: 'клиринг с сюрпризом' };
  await f.command('Хомяк, привет');
  assert.match(await f.command('Хомяк, тише!'), /Сутки/);
  f.restart();
  assert.match(await f.command('/hamster режим'), /Молчу до/);
  assert.match(await f.command('/hamster вкл'), /админ/);
  await f.tick(12 * 60000);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 1);
  assert.match(await f.command('Хомяк, где свечи?'), /клиринг/);
  assert.equal(f.calls.length, 2);
  assert.match(await f.command('/hamster вкл', 4), /вклиниваться/);
  assert.match(await f.command('/hamster выкл', 4), /выключены/);
  f.restart();
  await f.tick(24 * hour);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 2);
  assert.match(await f.command('/hamster режим'), /отключены/);
  await f.command('/hamster вкл', 4);
  await f.tick(11 * 60000);
  f.answer = witty;
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 3);
});

test('the charm menu describes passive use of chat only while the feature is enabled', async t => {
  const f = fixture(t);
  f.answer = { duck: 'Утка утащит плиту.', candle: 'Свеча в стакане.', hamster: 'Шерсть отрастёт.' };
  const menu = await f.command('/hamster');
  assert.match(menu, /4 реплики/);
  assert.match(menu, /Хомяк, тише/);
  await f.command('Хомяк, тише', 2);
  await f.tick(6000);
  const quiet = await f.command('/hamster');
  assert.match(quiet, /OpenAI/);
  assert.doesNotMatch(quiet, /4 реплики|Хомяк, тише/);
  assert.equal(f.calls.length, 2);
});

test('a direct call cancels an in-flight aside and pauses the next conversation', async t => {
  const f = fixture(t);
  let release;
  f.wait = new Promise(r => {
    release = r;
  });
  f.burst();
  t.mock.timers.tick(8000);
  assert.ok(f.say('Хомяк, тише'));
  release();
  await f.bot.drain();
  assert.equal(f.calls.length, 1);
  assert.equal(f.out.length, 1);
  assert.match(f.out[0].body.text, /Сутки/);
  await f.tick(2 * hour);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 1);
  await f.tick(23 * hour);
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 2);
});

test('duplicate poses still produce two distinct panels in one request, with the original captions', async t => {
  const f = fixture(t, { manual: true });
  for (const [i, style] of poses.entries()) {
    f.answer = {
      ...comic,
      style,
      before: style,
      setup: 'Вышла по лучшей цене',
      punch: 'Для тех, кто остался',
    };
    assert.ok(f.say('Хомяк, мем'));
    await f.bot.drain();
    assert.equal(f.calls.length, i + 1);
    assert.equal(f.out.at(-1).op, 'sendPhoto');
    const png = Buffer.from(await f.out.at(-1).body.get('photo').arrayBuffer());
    assert.equal(png.readUInt32BE(16), 1084, style);
    assert.equal(png.readUInt32BE(20), 1016, style);
    if (style === 'doubt' || style === 'hamster') {
      const { setup, punch } = f.answer;
      const [before, pose] = style === 'doubt' ? ['smug', 'doubt'] : ['hamster', 'shave'];
      assert.ok(png.equals(meme({ before, pose, setup, punch })));
    }
    await f.tick(6100);
  }
});

test('manual meme on a reply sends a PNG, its follow-up uses only generated captions', async t => {
  const f = fixture(t, { manual: true });
  f.answer = comic;
  const peer = {
    message_id: 7,
    chat,
    from: { id: 3, username: 'PRIVATE' },
    text: 'Стрижка хомяков на вечерке',
  };
  assert.ok(f.say('хомячок вкинь мем', 1, { reply_to_message: peer }));
  await f.bot.drain();
  assert.equal(f.calls[0].text.format.name, 'vt_meme');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].store, false);
  assert.equal(f.calls[0].max_output_tokens, 720);
  assert.equal(f.calls[0].reasoning.effort, 'low');
  assert.equal(f.calls[0].instructions.includes(peer.text), false);
  assert.deepEqual(JSON.parse(f.calls[0].input), { context: peer.text });
  assert.equal(f.out.at(-1).op, 'sendPhoto');
  const reply = {
    from: me,
    chat,
    photo: [{ file_id: 'PRIVATE_FILE' }],
    message_id: 1002,
    has_protected_content: true,
  };
  f.answer = { answer: 'это была демоверсия' };
  assert.ok(f.say('а где шерсть?', 2, { reply_to_message: reply }));
  await f.bot.drain();
  assert.deepEqual(JSON.parse(f.calls[1].input), {
    question: 'а где шерсть?',
    context: comic.setup + '\n' + comic.punch,
  });
  assert.doesNotMatch(JSON.stringify(f.calls), /PRIVATE/);
  assert.equal(f.out.at(-1).body.text, '🐹 ' + f.answer.answer);
});

test('broken mute state fails closed without disabling explicit calls', async t => {
  const f = fixture(t);
  writeFileSync(f.path, 'invalid');
  f.restart();
  f.burst();
  await f.tick();
  assert.equal(f.calls.length, 0);
  assert.match(await f.command('/hamster режим'), /не вмешиваюсь/);
  f.answer = { answer: 'я тут' };
  assert.match(await f.command('Хомяк, привет'), /я тут/);
  assert.equal(readFileSync(f.path, 'utf8'), 'invalid');
});

test('investment lines and the yellow trading duck replace unrelated school jokes', () => {
  for (const phrase of [
    'сдать лабу',
    'препод примет',
    'в общаге',
    'зачётку принеси',
    'студенты в итмо',
    'на паре',
    'пора на пересдачу',
    'обещали диплом',
    'лекция по акциям',
  ])
    assert.equal(safeLine(phrase, 150), undefined, phrase);
  for (const s of ['вечерняя сессия', 'валютная пара', 'заходит хомяк в стакан'])
    assert.equal(safeLine(s, 150), s);
  for (const pose of poses) {
    const pic = meme({ pose, before: 'single', setup: 'Вижу дно', punch: 'Беру второе' });
    assert.equal(pic.readUInt32BE(16), 508);
    assert.ok(pic.readUInt32BE(20) > 520);
  }
  const both = meme({ before: 'smug', pose: 'panic', setup: 'Зашёл в лонг', punch: 'Открыл новости' });
  assert.equal(both.readUInt32BE(16), 1084);
  assert.equal(both.readUInt32BE(20), 1016);
  const bytes = inflateSync(both.subarray(41, both.length - 16));
  let yellow = 0;
  for (let y = 0; y < 508; y++)
    for (let x = 0; x < 508; x++) {
      const i = y * (1084 * 3 + 1) + x * 3 + 1;
      if (bytes[i] > 200 && bytes[i + 1] > 155 && bytes[i + 2] < 80) yellow++;
    }
  assert.ok(yellow > 24000);
  for (const invalid of ['\u0000', 'a'.repeat(50), '☠'])
    assert.equal(meme({ pose: 'shave', setup: invalid, punch: 'Тест' }), undefined);
});
