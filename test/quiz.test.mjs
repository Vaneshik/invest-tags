import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { game } from '../src/quiz/game.mjs';
import { gameStore } from '../src/quiz/store.mjs';
import { award, standings } from '../src/quiz/score.mjs';
import { forecast, resolveQuestion, quote } from '../src/quiz/questions.mjs';
import { accountAwards, historyAwards } from '../src/portfolio/badges.mjs';
import { income } from '../src/portfolio/returns.mjs';

const H = 3600000,
  DAY = H * 24;
const start = Date.parse('2026-03-20T08:00:00Z');
const group = '-45',
  me = { id: 399, username: 'TestBot' };
const user = { id: 1, first_name: 'Саша', username: 'PROFILE_CANARY' };
const room = { id: -45, type: 'supergroup' };
const dm = { id: 1, type: 'private' };
const command = (text, chat = room, message_id = 5) => ({
  message: {
    chat,
    from: user,
    message_id,
    text,
    sender_tag: 'PRIVATE_MARK',
    reply_to_message: { text: 'SECRET' },
  },
});
const qmsg = {
  id: 80,
  from: user,
  message: { message_id: 7, chat: dm, from: me, has_protected_content: true },
};
const vote = (id, i, seq = id) => ({
  update_id: seq,
  poll_answer: {
    poll_id: 'abc',
    user: { ...user, id },
    option_ids: i === null ? [] : [i],
    option_persistent_ids: i === null ? [] : ['a' + i],
  },
});
const closed = counts => ({
  poll: {
    id: 'abc',
    total_voter_count: counts.reduce((x, y) => x + y),
    is_closed: true,
    options: counts.map((voter_count, i) => ({ persistent_id: 'a' + i, voter_count })).reverse(),
  },
});
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'invest-quiz-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secret = randomBytes(32);
  const calls = [];
  const f = { time: start, dir, secret, calls, can: true, valid: true, financeCalls: 0, polls: 0 };
  const tg = async (op, p) => {
    calls.push({ op, p });
    if (op === 'getChatMember') return { status: f.can ? 'member' : 'left' };
    if (op === 'sendMessage' && f.limit) {
      f.limit = false;
      throw { status: 429 };
    }
    if (op === 'sendMessage' || op === 'sendPhoto') return { message_id: 82 };
    if (op === 'sendPoll') {
      if (p instanceof FormData) {
        if (f.blockMedia) throw { status: 400 };
        p = { options: JSON.parse(p.get('options')) };
      }
      if (f.reject && p.question_entities) throw { status: 400 };
      return {
        message_id: 81,
        poll: {
          id: f.polls++ ? 'xyz' : 'abc',
          options: p.options.map((o, i) => ({ ...o, persistent_id: 'a' + i })),
        },
      };
    }
    if (op === 'stopPoll') {
      if (f.stopped) return f.stopped;
      throw { status: 400 };
    }
  };
  f.boot = () => {
    f.store = gameStore(dir, secret, group);
    f.app = game({
      store: f.store,
      me,
      tg,
      group: f.group ?? group,
      emoji: new Map([
        ['🔮', '22'],
        ['📈', '25'],
        ['🦆', '34'],
      ]),
      now: () => f.time,
      comment: f.comment,
      finance: {
        accountAwards: async () => {
          f.financeCalls++;
          return { revision: 42, earned: ['green', 'coupon'], shared: !!f.shared, secret: 'PRIVATE_MARK' };
        },
        setInfoBadges: async (id, preview) => {
          assert.equal(id, user.id);
          if (preview && !f.valid) return false;
          f.shared = !!preview;
          return true;
        },
        awardCurrent: () => f.valid,
      },
      questions: async () => ({
        chart: f.chart,
        kind: f.kind ?? 'rate',
        key: 'q' + f.polls,
        question: 'Куда ставка?',
        options: ['Вниз', 'Без изменений', 'Вверх'],
        close: f.time + 60000,
        check: f.time + 90000,
        expires: f.time + 5 * H,
      }),
      resolve: async () => f.fact,
    });
  };
  f.boot();
  f.run = u => f.app.handle(u);
  f.click = (data, q = {}) => f.run({ callback_query: { ...qmsg, data: 'g:' + data, ...q } });
  f.last = () => calls.at(-1).p;
  f.play = async () => {
    await f.run(command('/quiz@TestBot'));
    f.time += 100000;
    f.fact = { win: 0, proof: 'Факт', source: 'https://www.cbr.ru/' };
  };
  return f;
}

test('first active forecast appears before a player has points, without disclosing their choice', async t => {
  const f = fixture(t);
  await f.run(command('/quiz'));
  assert.match(JSON.stringify(f.app.publicProfile(1)), /Голосование до/);
  await f.run(vote(1, 0));
  const pending = JSON.stringify(f.app.publicProfile(1));
  assert.match(pending, /Прогноз принят · итог после/);
  assert.doesNotMatch(pending, /Вниз|Саша|PROFILE_CANARY/);
  assert.doesNotMatch(JSON.stringify(f.app.publicProfile(2)), /Прогноз принят/);
  f.app.forget(1);
  assert.deepEqual(f.app.publicProfile(1), []);
});

test('top, badge progress and direct links work in DMs without a portfolio. Group sees rules only', async t => {
  const f = fixture(t);
  await f.play();
  await f.run(vote(1, 0));
  await f.run(closed([1, 0, 0]));
  await f.app.check();
  for (const cmd of ['/top', '/start top']) {
    await f.run(command(cmd, dm));
    assert.match(f.last().text, /1\. Саша · \+2 · 1\/1/);
    assert.equal(f.last().chat_id, 1);
    assert.ok(
      f
        .last()
        .reply_markup.inline_keyboard.flat()
        .some(b => b.callback_data === 'g:card')
    );
  }
  await f.click('top:month:0');
  assert.equal(f.calls.at(-1).op, 'editMessageText');
  assert.match(f.last().text, /30 дней/);
  await f.click('all');
  assert.match(f.last().text, /✓ Первый тик/);
  await f.run(command('/badges'));
  assert.match(f.last().text, /Первый тик/);
  assert.doesNotMatch(f.last().text, /Саша|✓|Двойной плюс|Купонщик/);
  assert.equal(f.last().reply_markup.inline_keyboard[0][1].url, 'https://t.me/TestBot?start=badges');
  assert.equal(f.financeCalls, 0);
  f.can = false;
  await f.run(command('/start top', dm));
  assert.doesNotMatch(f.last().text, /Саша/);
  assert.match(f.last().text, /участникам/);
});

test('a private /quiz links to the group poll and never creates a round on its own', async t => {
  const f = fixture(t);
  f.group = '-1004455';
  f.boot();
  await f.run(command('/quiz', dm));
  assert.equal(f.polls, 0);
  assert.match(f.last().text, /в группе/);
  await f.run(command('/quiz', { ...room, id: -1004455 }));
  await f.run(command('/quiz', dm));
  assert.equal(f.last().reply_markup.inline_keyboard[0][0].url, 'https://t.me/c/4455/81');
  await f.run({
    message: {
      ...command('/quiz', { ...room, id: -1004455 }, 99).message,
      is_topic_message: true,
      message_thread_id: 17,
    },
  });
  assert.equal(f.last().message_thread_id, 17);
  assert.equal(f.last().reply_parameters, undefined);
  assert.equal(f.last().reply_markup.inline_keyboard[0][0].url, 'https://t.me/c/4455/81');
  assert.equal(f.polls, 1);
  assert.equal(f.financeCalls, 0);
});

test('the result has a private score popup, one optional joke and a guarded replay', async t => {
  const f = fixture(t);
  const comments = [];
  f.comment = (_m, _id, proof) => !f.busy && comments.push(proof);
  f.kind = 'market';
  f.boot();
  await f.play();
  await f.run(vote(1, 0));
  await f.run(closed([1, 0, 0]));
  await f.app.check();
  assert.equal(comments.length, 0);
  assert.deepEqual(
    f.last().reply_markup.inline_keyboard[0].map(b => b.callback_data),
    ['g:mine', 'g:roast:81', 'g:again:81']
  );
  const origin = { message: { from: me, chat: room, message_id: 82 } };
  await f.click('mine', origin);
  assert.equal(f.calls.at(-1).op, 'answerCallbackQuery');
  assert.ok(f.last().show_alert);
  assert.match(f.last().text, /№1/);
  assert.doesNotMatch(f.last().text, /Саша|PRIVATE_MARK/);
  await f.click('again:81');
  await f.click('again:55', origin);
  f.can = false;
  await f.click('roast:81', origin);
  await f.click('again:81', origin);
  assert.equal(comments.length, 0);
  assert.equal(f.polls, 1);
  f.can = true;
  f.busy = true;
  await f.click('roast:81', origin);
  assert.match(f.last().text, /Хомяк занят/);
  assert.ok(f.store.read().lastRound.proof);
  f.busy = false;
  await Promise.all([f.click('roast:81', origin), f.click('roast:81', origin)]);
  assert.deepEqual(comments, ['Факт']);
  f.boot();
  await f.click('roast:81', origin);
  assert.equal(comments.length, 1);
  await Promise.all([f.click('again:81', origin), f.click('again:81', origin)]);
  assert.equal(f.polls, 2);
  assert.equal(f.financeCalls, 0);
});

test('stopPoll counts settle even when the automatic closed poll update never arrives', async t => {
  const f = fixture(t);
  await f.play();
  await f.run(vote(1, 0));
  f.stopped = closed([1, 0, 0]).poll;
  await f.app.check();
  assert.equal(f.store.read().players[1].all.points, 2);
  assert.match(JSON.stringify(f.app.publicProfile(1)), /Первый тик/);
  assert.equal(f.financeCalls, 0);
  assert.equal(f.store.read().current, null);
});

test('a rate-limited result survives a restart and does not award twice', async t => {
  const f = fixture(t);
  await f.play();
  await f.run(vote(1, 0));
  await f.run(closed([1, 0, 0]));
  f.limit = true;
  await f.app.check();
  assert.equal(f.store.read().result.retries, 1);
  assert.doesNotMatch(JSON.stringify(f.store.read().result), /Саша/);
  f.boot();
  f.time += 60001;
  await f.app.check();
  assert.match(f.last().text, /Угадали 1 из 1/);
  assert.equal(f.store.read().players[1].all.points, 2);
  assert.equal(f.store.read().result, undefined);
});
test('one public poll survives reopening, a duplicate update and a delayed final vote', async t => {
  const f = fixture(t);
  await f.play();
  const post = f.last();
  assert.equal(post.is_anonymous, false);
  assert.equal(post.type, 'regular');
  assert.equal(post.allows_revoting, false);
  assert.equal(post.question_entities[0].custom_emoji_id, '22');
  assert.ok(post.protect_content);
  await f.run(vote(1, 0));
  await f.run(vote(1, 0));
  await f.run(closed([1, 1, 0]));
  const onDisk = readFileSync(join(f.dir, 'quiz.enc'));
  assert.ok(!onDisk.includes(Buffer.from(user.first_name)));
  assert.throws(() => gameStore(f.dir, randomBytes(32), group));
  assert.throws(() => gameStore(f.dir, f.secret, '-2'));
  f.boot();
  await f.app.check();
  assert.equal(f.store.read().players[1], undefined);
  await f.run(command('/quiz', room, 12));
  assert.equal(f.last().reply_parameters.message_id, 81);
  assert.equal(f.last().reply_markup, undefined);
  assert.equal(f.polls, 1);
  await f.run(vote(2, 1));
  await f.app.check();
  const s = f.store.read();
  assert.equal(s.current, null);
  assert.equal(s.players[1].all.points, 2);
  assert.equal(s.players[2].all.points, -1);
  assert.match(f.last().text, /Угадали 1 из 2/);
  assert.doesNotMatch(JSON.stringify(s) + JSON.stringify(f.calls), /SECRET|PRIVATE_MARK|PROFILE_CANARY/);
  f.boot();
  await f.run(vote(1, 0));
  await f.app.check();
  await f.run(command('/quiz', room, 13));
  assert.equal(f.polls, 2);
  assert.equal(f.financeCalls, 0);
  assert.equal(f.store.read().players[1].all.points, 2);
});
test('unknown poll, edited vote, retraction, leaving the group, channel and non-member', async t => {
  const f = fixture(t);
  await f.play();
  await f.run({ poll_answer: { poll_id: 'foreign', user, option_ids: [1] } });
  await f.run(vote(1, 0, 1));
  await f.run(vote(1, null, 3));
  await f.run(vote(1, 0, 2));
  await f.run(vote(2, 1));
  f.app.forget(2);
  await f.run(vote(3, 0));
  f.can = false;
  await f.run(vote(4, 2));
  await f.run({ update_id: 6, poll_answer: { poll_id: 'abc', voter_chat: { id: -222 }, option_ids: [1] } });
  await f.run(closed([1, 2, 1]));
  await f.app.check();
  assert.deepEqual(Object.keys(f.store.read().players), ['3']);
  assert.match(f.last().text, /Угадали 1 из 1/);
});
test('mismatched totals and absent sources cannot award points or block a new question', async t => {
  const f = fixture(t);
  await f.play();
  await f.run(vote(1, 0));
  await f.run(closed([2, 0, 0]));
  await f.app.check();
  f.time += 181000;
  await f.app.check();
  assert.match(f.last().text, /сверить/);
  assert.deepEqual(f.store.read().players, {});
  await f.run(command('/quiz', room, 8));
  f.fact = null;
  f.time += 7 * H;
  await f.app.check();
  assert.match(f.last().text, /снят/);
  assert.equal(f.store.read().current, null);
});
test('private route never opens accounts on public commands or forged callbacks', async t => {
  const f = fixture(t);
  for (const cmd of ['/badges', '/start badges', '/top']) await f.run(command(cmd));
  await f.run(command('/start badges', dm));
  await f.click('money', { message: { ...qmsg.message, chat: room } });
  await f.click('money', { from: { id: 5 } });
  await f.click('money', { message: { ...qmsg.message, from: { id: 999 } } });
  await f.run({ ...command('/quiz'), message: { ...command('/quiz').message, forward_origin: {} } });
  await f.run(command('/quiz@someone'));
  await f.run(command('/quiz', { ...room, id: -77 }));
  assert.equal(f.polls, 0);
  assert.equal(f.financeCalls, 0);
  assert.ok(!JSON.stringify(f.calls).includes('Двойной плюс'));
  f.can = false;
  await f.click('money');
  assert.equal(f.financeCalls, 0);
});
test('old unprotected private menus never receive financial data by edit or confirm a new preview', async t => {
  const f = fixture(t);
  const old = { message: { ...qmsg.message, has_protected_content: false } };
  await f.click('money', old);
  assert.equal(f.calls.at(-1).op, 'sendMessage');
  assert.equal(f.last().protect_content, true);
  assert.equal(f.last().chat_id, user.id);
  assert.match(f.last().text, /Купонщик/);
  const preview = async () => {
    await f.click('info-on', old);
    assert.equal(f.last().protect_content, true);
    return f.last().reply_markup.inline_keyboard[0][1].callback_data.slice(2);
  };
  await f.click(await preview(), old);
  assert.ok(!f.shared);
  await f.click(await preview(), { message: { ...qmsg.message, message_id: 82 } });
  assert.ok(f.shared);
  assert.ok(
    f.calls.filter(c => c.op === 'sendMessage').every(c => c.p.protect_content && c.p.chat_id === user.id)
  );
});

test('info sharing requires a fresh confirmation in the same private message and can be turned off directly', async t => {
  const f = fixture(t);
  const groupClick = { message: { ...qmsg.message, chat: room } };
  await f.click('info-on', groupClick);
  assert.equal(f.financeCalls, 0);
  const preview = async () => {
    await f.click('info-on');
    assert.match(f.last().text, /Двойной плюс, Купонщик/);
    assert.match(f.last().text, /будущие/);
    return f.last().reply_markup.inline_keyboard[0][1].callback_data.slice(2);
  };
  await f.click('money');
  assert.match(f.last().text, /только тебе/);
  let token = await preview();
  await f.click(token, { message: { ...qmsg.message, message_id: 12 } });
  assert.ok(!f.shared);
  token = await preview();
  f.time += 120001;
  await f.click(token);
  assert.ok(!f.shared);
  token = await preview();
  f.valid = false;
  await f.click(token);
  assert.ok(!f.shared);
  f.valid = true;
  token = await preview();
  await f.click(token, groupClick);
  assert.ok(!f.shared);
  await f.click(token);
  assert.ok(f.shared);
  assert.match(f.last().text, /видно в \/info/);
  await f.click('info-off', groupClick);
  assert.ok(f.shared);
  await f.click('info-off');
  assert.equal(f.shared, false);
  await f.click(token);
  assert.equal(f.shared, false);
  assert.ok(!f.calls.some(c => c.op !== 'getChatMember' && c.p.chat_id === group));
  assert.doesNotMatch(JSON.stringify(f.calls), /PRIVATE_MARK/);
});

test('account publication requires current data, a bound preview and a single explicit private confirmation', async t => {
  const f = fixture(t);
  const prepare = async () => {
    await f.click('preview:green');
    assert.match(f.last().text, /Что узнает чат/);
    return f.last().reply_markup.inline_keyboard[0][1].callback_data.slice(2);
  };
  const pub = () => f.calls.filter(x => x.op === 'sendMessage' && x.p.chat_id === group);
  let token = await prepare();
  await f.click(token, { from: { id: 2 }, message: { ...qmsg.message, chat: { type: 'private', id: 2 } } });
  f.time += 120001;
  await f.click(token);
  token = await prepare();
  f.valid = false;
  await f.click(token);
  f.valid = true;
  token = await prepare();
  await f.click('money');
  await f.click(token);
  assert.equal(pub().length, 0);
  token = await prepare();
  await f.click(token);
  await f.click(token);
  assert.equal(pub().length, 1);
  assert.equal(pub()[0].p.text, 'Саша · Двойной плюс');
  assert.doesNotMatch(JSON.stringify(pub()), /MARK|SECRET|TWR|%|₽/);
});
test('poll fallback preserves open voting, top toggles and removal do not require a broker', async t => {
  const f = fixture(t);
  f.reject = true;
  await f.play();
  assert.equal(f.last().question_entities, undefined);
  assert.equal(f.last().is_anonymous, false);
  await f.run(vote(1, 0));
  await f.run(closed([1, 0, 0]));
  await f.app.check();
  await f.run(command('/top'));
  assert.match(f.last().text, /Саша/);
  await f.click('hide');
  await f.run(command('/top'));
  assert.doesNotMatch(f.last().text, /Саша/);
  await f.click('show');
  await f.click('top:month:0', { message: { ...qmsg.message, chat: room } });
  assert.match(f.last().text, /Саша/);
  await f.click('erase');
  const token = f.last().reply_markup.inline_keyboard[0][1].callback_data.slice(2);
  await f.click(token);
  assert.deepEqual(f.store.read().players, {});
  assert.equal(f.financeCalls, 0);
});

test('forecast, short quizzes, ties, achievements and trailing 30 MSK days have separate counters', () => {
  const players = {};
  for (let i = 0; i < 5; i++) {
    const votes = {};
    for (let id = 1; id <= 6; id++) votes[id] = { name: 'Имя ' + id, choice: i > 1 && id === 1 ? 0 : 1 };
    award(players, { kind: 'rate', options: [0, 1, 2], close: start + i * DAY, votes }, 0);
  }
  for (let i = 0; i < 3; i++)
    award(
      players,
      { kind: 'news', options: [0, 1], close: start + DAY * 6, votes: { 1: { name: 'Имя 1', choice: 0 } } },
      0
    );
  const a = players[1];
  assert.equal(a.all.points, 4);
  assert.equal(a.news.hits, 3);
  assert.deepEqual(new Set(a.badges), new Set(['first', 'solo', 'oracle', 'back', 'streak', 'news']));
  assert.deepEqual(
    standings(players, 'all', start + DAY * 7).map(r => r.rank),
    [1, 2, 2, 2, 2, 2]
  );
  assert.equal(standings(players, 'month', start + DAY * 35).length, 0);
  assert.equal(standings(players, 'news', start + DAY * 35)[0].points, 3);
});
const xml = (date, value) =>
  '<ValCurs Date="' +
  date +
  '"><Valute ID="R01375"><CharCode>CNY</CharCode><Nominal>1</Nominal><Value>' +
  value +
  '</Value></Valute><Valute ID="R01235"><CharCode>USD</CharCode><Nominal>1</Nominal><Value>' +
  value +
  '</Value></Valute></ValCurs>';
test('the official rate must match the target date; integer comparison includes corridor endpoints', async () => {
  const t = Date.parse('2026-11-18T18:00:00+03:00');
  const q = await forecast(t, [], async () => xml('19.11.2026', '12,0000'));
  assert.equal(q.target, '20.11.2026');
  assert.equal(await forecast(t, [q.key], async () => xml('19.11.2026', '12,0000')), undefined);
  assert.equal(await resolveQuestion(q, q.check, async () => xml('19.11.2026', '12,0000')), undefined);
  for (const [value, k] of [
    ['11,9699', 0],
    ['11,9700', 1],
    ['12,0300', 1],
    ['12,0301', 2],
  ]) {
    assert.equal((await resolveQuestion(q, q.check, async () => xml(q.target, value))).win, k);
  }
  assert.equal((await resolveQuestion(q, q.expires, async () => null)).void, true);
  assert.equal(quote(xml('19.11.2026', '0,0000'), 'USD'), undefined);
});
test('a calendar announcement is not an outcome, previous central bank release never settles the game', async () => {
  const event = (d, n) =>
    '<a href="/press/pr/?file=' +
    d +
    '_133000key.htm">Банк России принял решение снизить ключевую ставку до ' +
    n +
    '% годовых</a>';
  const before = event('13022026', '15,50');
  const q = await forecast(start, [], async url =>
    url.includes('cal_mp')
      ? '20&nbsp;марта 2026 года Заседание Совета директоров Банка России по ключевой ставке'
      : before
  );
  assert.equal(q.kind, 'rate');
  assert.equal(q.target, '20.03.2026');
  assert.equal(await resolveQuestion(q, q.check, async () => before), undefined);
  assert.equal((await resolveQuestion(q, q.check, async () => event('20032026', '15,00'))).win, 0);
});
test('financial awards respect missing periods, flow-adjusted drawdowns and unique executed payouts', async () => {
  const data = { fullPeriod: [true, true], dailyFrom: [null, null], twr: [12, 3] };
  const op = (id, kind, units) => ({
    id,
    type: 'OPERATION_TYPE_' + kind,
    date: new Date(start - 360000).toISOString(),
    payment: { currency: 'rub', units: String(units) },
  });
  const payments = Array.from({ length: 10 }, (_, i) => op(String(i), 'DIVIDEND', 10));
  const stats = {};
  const periods = await income(
    async () => ({
      items: [...payments, payments[0], op('x', 'DIV_EXT', -2), op('c', 'COUPON', 3)],
      hasNext: false,
    }),
    ['1'],
    start,
    stats
  );
  assert.equal(stats.dividends, 10);
  assert.deepEqual(accountAwards(data, periods, stats), ['green', 'moon', 'coupon', 'stipend', 'rent']);
  assert.deepEqual(accountAwards({ ...data, dailyFrom: [1, null] }), []);
  assert.deepEqual(accountAwards({ ...data, fullPeriod: [false, true] }), []);
  const series = [100, 70, 100, 100].map((value, i) => ({ value, time: start + i * DAY }));
  assert.deepEqual(historyAwards(series, []), ['return']);
  assert.deepEqual(historyAwards(series, [{ time: start + H, amount: -30 }]), []);
  const dates = Array.from({ length: 92 }, (_, i) => ({
    time: Date.parse('2025-12-31T12:00Z') + i * DAY,
    value: 500 - i,
  }));
  assert.deepEqual(historyAwards(dates, []), ['diploma']);
  dates.splice(20, 1);
  assert.deepEqual(historyAwards(dates, []), []);
});

test('chart goes in the poll, then the verified result photo, without player content or broker access', async t => {
  const f = fixture(t);
  f.chart = { lines: [{ ticker: 'SBER', price: 270, points: [0, 1, -1] }], start, end: start + 120000 };
  await f.play();
  const post = f.last();
  assert.equal(JSON.parse(post.get('media')).media, 'attach://chart');
  assert.equal(post.get('is_anonymous'), 'false');
  assert.equal(post.get('allows_revoting'), 'false');
  assert.equal(post.get('chart').type, 'image/png');
  assert.equal(
    Buffer.from(await post.get('chart').arrayBuffer())
      .subarray(0, 8)
      .toString('hex'),
    '89504e470d0a1a0a'
  );
  assert.doesNotMatch([...post.values()].join(''), /SECRET|PRIVATE_MARK|PROFILE_CANARY/);
  await f.run(vote(1, 0));
  await f.run(closed([1, 0, 0]));
  f.fact.chart = { ...f.chart, result: true };
  f.fact.proof = 'Сбер +0,12%  ·  Яндекс +0,04%  ·  ВТБ −0,01%';
  f.fact.sources = ['SBER', 'YDEX', 'VTBR'].map(t => ({ url: 'https://example.com/' + t }));
  f.boot();
  await f.app.check();
  assert.equal(f.calls.at(-1).op, 'sendPhoto');
  assert.match(f.last().get('caption'), /Угадали 1 из 1/);
  assert.equal(f.last().get('photo'), 'attach://chart');
  const caption = f.last().get('caption');
  assert.deepEqual(
    JSON.parse(f.last().get('reply_markup')).inline_keyboard[0].map(b => b.callback_data),
    ['g:mine', 'g:again:81']
  );
  assert.doesNotMatch(caption, /за промах|\/quiz|\/top/i);
  const links = JSON.parse(f.last().get('caption_entities')).filter(e => e.type === 'text_link');
  assert.deepEqual(
    links.map(e => caption.slice(e.offset, e.offset + e.length)),
    f.fact.proof.split('  ·  ')
  );
  assert.deepEqual(
    links.map(e => e.url),
    f.fact.sources.map(e => e.url)
  );
  assert.equal(f.financeCalls, 0);
  f.blockMedia = true;
  await f.run(command('/quiz', room, 20));
  assert.equal(f.last().is_anonymous, false);
  assert.equal(f.polls, 2);
});
