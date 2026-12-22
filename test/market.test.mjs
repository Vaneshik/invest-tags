import test from 'node:test';
import assert from 'node:assert/strict';
import { questions, resolveQuestion } from '../src/quiz/questions.mjs';
import { award, standings } from '../src/quiz/score.mjs';
import { pollBody, result } from '../src/quiz/views.mjs';

const minute = 60000;
const day = Date.parse('2026-12-22T13:00:00+03:00');
const night = day + 11 * 60 * minute;
const stamp = t => new Date(t + 180 * minute).toISOString().slice(0, 19).replace('T', ' ');
function tape(start, stock, price = () => 100, open = 100) {
  const data = Array.from({ length: 30 }, (_, i) => {
    const t = start + minute * i;
    return stock
      ? [stamp(t), open, price(i), stamp(t + 59999), 5]
      : [t, String(open), 0, 0, String(price(i)), '5', t + 59999];
  });
  return stock ? { candles: { columns: ['begin', 'open', 'close', 'end', 'volume'], data } } : data;
}
const draw = (
  t,
  used = [],
  read = url => tape(t - (url.includes('moex') ? 35 : 30) * minute, url.includes('moex'))
) => questions({ now: () => t, read, pick: () => 0 })(used);

test('rotation includes a future race, with a full minute between vote cutoff and open', async () => {
  const q = await draw(day, ['market-move-T-0']);
  assert.equal(q.mode, 'race');
  assert.equal(q.market, 'moex');
  assert.equal(new Set(q.symbols).size, 3);
  assert.equal(q.start - q.close, minute);
  assert.equal(q.end - q.start, 30 * minute);
  assert.equal(q.win, undefined);
  const poll = pollBody(q);
  assert.deepEqual(
    poll.options.map(o => o.text),
    q.options
  );
  assert.ok(poll.close_date * 1000 > q.close && poll.close_date * 1000 < q.start);
  assert.match(poll.description, /13:06–13:36/);
  assert.doesNotMatch(poll.description, /\n|\/top|\/badges|попадание/);
  let queries = 0;
  const read = url => {
    queries++;
    const value = url.includes('/SBER/') ? 98 : url.includes('/GAZP/') ? 197 : 95;
    return tape(q.start, true, () => value, value === 197 ? 200 : 100);
  };
  assert.equal(await resolveQuestion(q, q.check - 1, read), undefined);
  assert.equal(queries, 0);
  const fact = await resolveQuestion(JSON.parse(JSON.stringify(q)), q.check, read);
  assert.equal(fact.win, 1);
  assert.equal(result(q, fact).rows, undefined);
  assert.equal(result(q, fact).sources.length, 3);
  assert.match(fact.proof, /Газпром -1,5000%/);
  assert.equal((await resolveQuestion(q, q.check, () => tape(q.start, true))).void, true);
  assert.equal(await resolveQuestion(q, q.check, () => tape(q.start - minute, true)), undefined);
  assert.deepEqual(await resolveQuestion(q, q.expires, read), { void: true });
});

test('night, stale MOEX and outages use fresh spot data only; no fallback trivia', async () => {
  assert.equal((await draw(night)).market, 'spot');
  for (const fail of [
    () => tape(day - 55 * minute, true),
    () => {
      throw Error();
    },
  ]) {
    const q = await draw(day, [], url => (url.includes('moex') ? fail() : tape(day - 30 * minute, false)));
    assert.equal(q.market, 'spot');
  }
  assert.equal(await draw(night, [], url => (url.includes('cbr.ru') ? '' : [])), undefined);
});

test('first touch uses minute closes, includes boundary and refuses gaps before a hit', async () => {
  const q = await draw(night, ['market-race-BTC-ETH-SOL-0']);
  assert.equal(q.mode, 'touch');
  assert.notEqual(q.symbols[0], 'BTC');
  const candles = tape(q.start, false, i => (i === 3 ? 100.35 : i > 5 ? 98 : 100));
  assert.equal((await resolveQuestion(q, q.check, () => candles)).win, 2);
  assert.equal((await resolveQuestion(q, q.check, () => tape(q.start, false))).win, 1);
  candles.splice(2, 1);
  assert.equal(await resolveQuestion(q, q.check, () => candles), undefined);
});

test('finish uses exact inclusive thresholds, ignores intraround moves and later prices', async () => {
  const q = await draw(day);
  assert.equal(q.mode, 'move');
  for (const [close, win] of [
    [99.89, 0],
    [99.9, 1],
    [100.1, 1],
    [100.11, 2],
  ]) {
    const bars = tape(q.start, true, i => (i === 29 ? close : 150));
    bars.candles.data.push(...tape(q.end, true, () => 180).candles.data);
    assert.equal((await resolveQuestion(q, q.check, () => bars)).win, win);
  }
  const restart = await draw(day, [q.key]);
  assert.equal(restart.mode, 'race');
});

test('race score counts in both leaderboards, previous player profiles retain existing wins', async () => {
  const q = await draw(day, ['market-move-T-0']);
  const players = {};
  q.votes = { 1: { name: 'A', choice: 0 }, 2: { name: 'B', choice: 1 } };
  award(players, { ...q, mode: 'move' }, 0);
  for (let i = 0; i < 3; i++) award(players, q, 0);
  assert.ok(players[1].badges.includes('race'));
  assert.equal(standings(players, 'race', day)[0].points, 6);
  assert.equal(standings(players, 'all', day)[0].points, 8);
  assert.equal(standings(players, 'race', day)[1].points, -3);
  const visible = award(players, q, 0);
  assert.match(result(q, { win: 0, proof: 'OK' }, visible).text, /A 🔥×5/);
  players[1].hidden = true;
  assert.deepEqual(award(players, q, 0).winners, []);
});
