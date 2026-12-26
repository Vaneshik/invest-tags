import test from 'node:test';
import assert from 'node:assert/strict';
import { askLuna } from '../src/luna/api.mjs';
import { conversationLine, privateInput } from '../src/luna/lines.mjs';
import { createLunaChat } from '../src/telegram/luna.mjs';
import { incomeText, statusText, tokenMenu } from '../src/telegram/messages.mjs';
import { portfolio } from '../src/quiz/views.mjs';
import { isMarketResult } from '../src/quiz/market.mjs';

const chat = { id: -1537, type: 'supergroup' };
const from = { id: 1234, first_name: 'PRIVATE_NAME', username: 'PRIVATE_USER' };
const me = { id: 5, is_bot: true, username: 'TestBot' };
const held = [
  'шорчу сбер',
  'вышла из Яндекса',
  'усредняю Фосагро',
  'моя средняя по газику ниже',
  'сижу по уши в Роснефти',
  'у меня половина в яше',
  'Сейчас у Пети двадцать акций Татнефти',
  'перевела бумаги с ИИС',
  'докинул в сбер',
  'у меня три лота Лукойла',
  'мне на ИИС пришли купоны',
  'У меня 120 GAZP',
  'купила ОФЗ на зарплату',
  'минус 5,4 % за год',
  'М-2.4% Г+18.7%',
  'Мой результат – 4321,57',
  'Половина депо в яндексе',
  'взяла сбер',
  'залетел в лонг по сберу',
  'переложилась в ВТБ',
  'мой плюс за месяц',
  'добавил себе втб',
  'вложила 80к в Сбер',
  'купонщик',
  'продала всё',
  'получил дивиденды',
  'взял ５ штук на закрытии',
  'Купоны — 333,51 ₽',
  'мой счёт зелёный',
  'плюс тридцать процентов',
  'я держу SBER',
  'скрытый токен',
  'стоимость активов',
  'Счетов в расчёте — 3',
  'Мои бумаги только растут',
  'Саша · Двойной плюс',
  'я в сбере',
  'мы в GAZP',
  'я в Лукойле и металлургах',
  'ты слышала я теперь в Яндексе',
  'мы уже давно в энергетиках',
  'вес газика у меня половина',
  'скинул ГАЗП',
  'сегодня скинула всё что было в Сбере',
  'в чат скинул как слил все акции',
  'скинул мем, а потом скинул Сбер',
  'скинул скрин в чат, у меня яндекс',
  'хомяк купил на хаях Сбер',
  'я хомяк купил на хаях',
  'про хомяка, который купил на хаях, я продал на дне',
  'SBER 120',
  'Яндекс 3',
  'прилетели дивы',
  'I bought SBER',
  '{"accountId":"DUMMY","instrumentUid":"PRIVATE"}',
  'OPERATION_TYPE_DIVIDEND',
  'доход по счету +４２',
];

function simulator() {
  const calls = [],
    out = [];
  let now = 100000;
  const tg = async (op, body) => {
    if (op === 'sendChatAction') return;
    out.push(body);
    return { message_id: 500 + out.length };
  };
  const bot = createLunaChat({
    tg,
    group: String(chat.id),
    me,
    key: 'test',
    now: () => now,
    request: async (url, params) => {
      calls.push(JSON.parse(params.body));
      throw new Error('test transport');
    },
  });
  const ask = async (text, props = {}) => {
    now += 65000;
    assert.equal(bot.handle({ message_id: now, chat, from, text, ...props }), true);
    await bot.drain();
  };
  return { calls, out, ask };
}

test('personal trades stay local in direct questions, reply memes, manual quotes and spontaneous chat', async () => {
  const { calls, out, ask } = simulator();
  for (const sample of held) {
    const reply_to_message = { from: { id: 99 }, chat, message_id: 7, text: sample };
    assert.equal(privateInput(sample), true, sample);
    assert.equal(conversationLine(reply_to_message), undefined, sample);
    await ask('Хомячок, ' + sample);
    await ask('Хомячок, мем', { reply_to_message });
    await ask('/hamster жги', { reply_to_message, quote: { is_manual: true, text: sample } });
    assert.equal(calls.length, 0, sample);
    assert.ok(out.slice(-3).every(m => m.protect_content && !m.text.includes(sample)));
  }
  assert.equal(out.length, held.length * 3);
});

test('cartoon memes can use a trade verb only in a stockless fictional setup', async () => {
  const { calls, ask } = simulator();
  for (const question of [
    'про то как хомяк купил на хаях',
    'про утку, которая продала на дне',
    'хомяк взял в руки ножницы',
  ]) {
    await ask('Хомячок, мем ' + question);
    assert.equal(calls.at(-1)?.text.format.name, 'vt_meme');
    assert.deepEqual(JSON.parse(calls.at(-1).input), { question });
  }
  await ask('Хомячок, мем про хомяка, который купил на хаях Сбер');
  await ask('Хомячок, мем про то как я купил на хаях');
  await ask('Хомячок, мем хомяк купил на хаях', {
    reply_to_message: { from: { id: 33 }, chat, text: 'у меня Сбер', message_id: 14 },
  });
  assert.equal(calls.length, 3);
});

test('pasting real-format reports, receipts and financial badges into a question never reaches the model', async () => {
  const data = {
    ids: ['PRIVATE_ACCOUNT'],
    history: [{ time: Date.now() }],
    connections: [{ ids: ['PRIVATE_ACCOUNT'], added: 1, number: 1, ref: 'PRIVATE_REF' }],
    profits: [1122, 3344],
    twr: [1, 2],
    issue: { time: 1, ticker: 'PRIVATE_ASSET', stage: 'bond' },
  };
  const drafts = [
    statusText(data),
    tokenMenu(data).text,
    incomeText([{ days: 30, totals: { COUPON: { RUB: 8273000000n } } }]),
    portfolio({ earned: ['coupon', 'green'] }).text,
  ];
  const { calls, out, ask } = simulator();
  for (const text of drafts) {
    await ask('/hamster мем', { reply_to_message: { from, chat, text, message_id: 98 } });
  }
  await ask('/hamster', {
    reply_to_message: {
      from,
      chat,
      text: 'секция Сбер',
      entities: [{ type: 'spoiler', offset: 7, length: 4 }],
    },
    quote: { is_manual: true, text: 'Сбер' },
  });
  await ask('/hamster мем', { reply_to_message: { from, chat, text: 'Сбер', is_automatic_forward: true } });
  assert.equal(calls.length, 0);
  assert.doesNotMatch(JSON.stringify(out), /PRIVATE|1122|3344|купонщик|₽/i);
});

test('generic questions, market slang and ordinary jokes remain usable', async () => {
  const { calls, ask } = simulator();
  const topics = [
    'что такое шорт?',
    'кто держит плиту в стакане?',
    'что такое дивидендный гэп?',
    'маржин-колл звонит третий раз. Мы встречаемся?',
    'куда Сбер за 15 минут?',
    'вечерка до 23:50?',
    'рынок за 30 минут уже 3 раза развернулся',
    'хомяк опять вышел из парикмахерской?',
    'я в чат скинул мем про хомяка',
    'скинула скрин свечи в чат',
    'я в шоке от этой свечи',
    'расскажи про Мосбиржу',
    'когда свеча закрывается?',
    'а что хомяк говорит сразу после стрижки?',
  ];
  for (const text of topics) {
    await ask('Хомячок, ' + text);
    assert.deepEqual(JSON.parse(calls.at(-1)?.input ?? '{}'), { question: text }, text);
  }
  assert.equal(calls.length, topics.length);
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE/);
});

const spoken = ['почему на бирже так людно', 'опять вечерка', 'ага все ждут', 'хомяков стригут в две смены'];
const lines = spoken.map((text, i) => ({ text, speaker: 'AB'[i % 2] }));
const story = { id: 0, source: 'Редакция', title: 'Собрание акционеров', time: new Date(0).toISOString() };

test('the final request boundary rejects extra fields, raw profiles, fake game results and unrelated context', async () => {
  let count = 0;
  const request = async () => {
    count++;
    throw Error('unexpected network');
  };
  const deny = (name, input) =>
    assert.rejects(askLuna({ name, input, request, key: 'test', timeout: 1000 }), /Rejected model input/);
  const marker = { id: 45678, accounts: ['PRIVATE'], twr: [3, 2], profits: [999, 888] };
  for (const name of [
    'vt_chat',
    'vt_charms',
    'vt_meme',
    'vt_aside',
    'market_scores',
    'market_digest',
    'unknown',
  ])
    await deny(name, marker);
  await deny('vt_chat', { question: 'как рынок?', portfolio: marker });
  await deny('vt_chat', { question: marker });
  await deny('vt_chat', { context: 'взяла сбер' });
  await deny('vt_chat', { ownText: marker });
  await deny('vt_chat', { ownText: 'тест', context: 'реплай' });
  await deny('vt_chat', { ownText: 'я в Сбере' });
  await deny('vt_chat', { question: 'У меня 120 GAZP' });
  await deny('vt_meme', { question: 'доход 3000 ₽' });
  await deny('vt_chat', { context: '120', question: 'почему?' });
  await deny('vt_aside', { lines: [...lines.slice(0, 3), { speaker: 'B', text: '15.30 хаха' }] });
  await deny('vt_charms', { context: 'PRIVATE' });
  await deny('vt_meme', { context: marker });
  await deny('vt_meme', { question: 'Сбер', context: 'у меня' });
  await deny('vt_aside', { lines: [...lines, { speaker: 'A', text: 'дополнительная реплика' }] });
  await deny('vt_aside', { lines: lines.map(l => ({ ...l, author: marker })) });
  await deny('vt_aside', { lines: lines.map(l => ({ ...l, speaker: 'PRIVATE_USER' })) });
  await deny('vt_aside', { lines: lines.map(l => ({ ...l, text: 'акции на бирже' })) });
  await deny('vt_aside', { lines: [...lines.slice(0, 3), { speaker: 'B', text: 'шорчу сбер' }] });
  await deny('vt_chat', { result: '30 дней — +1.25% 365 дней — +15%' });
  await deny('vt_chat', { result: 'Сбер +0,12%  ·  PRIVATE_NAME' });
  await deny('market_scores', [{ ...story, article: 'PRIVATE' }]);
  await deny('market_digest', [{ ...story, excerpt: marker }]);
  await deny('market_digest', [{ ...story, accounts: marker }]);
  assert.equal(count, 0);
});

test('button commentary accepts all three public market result formats', () => {
  for (const text of [
    'Сбер +0,12%',
    'BTC +1,0000%  ·  XRP -1,2000%  ·  SOL 0,0000%',
    'Газпром к 18:25 МСК · -0,0765%',
    'Финиш · Т-Технологии +0,1000%',
  ])
    assert.equal(isMarketResult(text), true, text);
});
