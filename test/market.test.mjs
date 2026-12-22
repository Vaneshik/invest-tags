import test from 'node:test';
import assert from 'node:assert/strict';
import { questions, resolveQuestion } from '../src/quiz/questions.mjs';
import { award, standings } from '../src/quiz/score.mjs';
import { pollBody, result } from '../src/quiz/views.mjs';
import { chartImage } from '../src/quiz/chart.mjs';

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

test('MOEX chart uses named OHLC fields and retains missing minutes on the time axis', async () => {
  const data = tape(day - 35 * minute, true, () => 101);
  data.candles.columns.push('low', 'high');
  for (const row of data.candles.data) row.push(98, 103);
  data.candles.data.splice(4, 1);
  const q = await draw(day, [], () => data);
  const saved = JSON.parse(JSON.stringify(q.chart));
  const line = saved.lines[0];
  assert.equal(line.currency, 'RUB');
  assert.equal(line.bars.length, 30);
  assert.equal(line.bars[4], null);
  assert.deepEqual(line.bars[0], { open: 0, high: 3, low: -2, close: 1, volume: 5 });
  const image = chartImage(saved);
  assert.equal(image.readUInt32BE(20), 556);
  line.bars[0].high = 2;
  assert.notDeepEqual(image, chartImage(saved));
  data.candles.data[0].pop();
  const fallback = await draw(day, [], () => data);
  assert.equal(fallback.chart.lines[0].bars, undefined);
  assert.equal(chartImage(fallback.chart).readUInt32BE(20), 462);
});

test('spot wicks appear on the chart but only minute closes settle the first touch', async () => {
  const q = await draw(night, ['market-race-BTC-ETH-SOL-0']);
  const bars = tape(q.start, false, i => (i === 6 ? 99 : 100));
  for (const bar of bars) {
    bar[2] = '101.00000000';
    bar[3] = '98.00000000';
    bar[5] = '14.75';
  }
  const fact = await resolveQuestion(q, q.check, () => bars);
  assert.equal(fact.win, 0);
  assert.equal(fact.chart.hit, 7);
  const line = fact.chart.lines[0];
  assert.equal(line.currency, 'USDT');
  assert.deepEqual(line.bars[6], { open: 0, high: 1, low: -2, close: -1, volume: 14.75 });
  assert.equal(chartImage(fact.chart).readUInt32BE(20), 556);
  const race = await draw(night, ['market-move-BNB-0'], () =>
    bars.map((r, i) => [
      night - 30 * minute + i * minute,
      ...r.slice(1, 6),
      night - 29 * minute + i * minute - 1,
    ])
  );
  assert.equal(race.chart.lines.length, 3);
  assert.ok(race.chart.lines.every(l => !l.bars));
  assert.equal(chartImage(race.chart).readUInt32BE(20), 462);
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
