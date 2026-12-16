import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyReturns } from '../src/portfolio/daily.mjs';
import { measure, DAY, needsUpdate } from '../src/portfolio/returns.mjs';
import { statusText } from '../src/telegram/messages.mjs';

const points = (...values) => values.map((value, time) => (value === null ? null : { time, value }));
const near = (a, b) => assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-8);

test('daily compounding and arithmetic sum differ even when no money moves', () => {
  assert.deepEqual(dailyReturns(points(100, 150, 75), []), { twr: -25, sum: 0 });
});
test('flows count once, at start for deposits and end for withdrawals', () => {
  const result = dailyReturns(points(100, 110, 66), [
    { time: 0, amount: 200 },
    { time: 1, amount: 100 },
    { time: 1, amount: -110 },
    { time: 2, amount: -55 },
  ]);
  near(result.twr, 21);
  near(result.sum, 20);
});
test('empty days, liquidation and reinvestment do not create returns', () => {
  const result = dailyReturns(points(0, 100, 0, 220), [
    { time: 1, amount: 100 },
    { time: 2, amount: -100 },
    { time: 3, amount: 200 },
  ]);
  near(result.twr, 10);
  near(result.sum, 10);
  assert.equal(dailyReturns(points(0, 0), []).twr, null);
  assert.equal(dailyReturns(points(100, 0), []).twr, -100);
});
test('a missing daily price only permits compounding across a flow-free interval', () => {
  const gap = points(100, null, 125);
  assert.deepEqual(dailyReturns(gap, []), { twr: 25, sum: null });
  assert.equal(dailyReturns(gap, [{ time: 1, amount: 10 }]).twr, null);
  assert.equal(dailyReturns(points(100, 125), [{ time: 1, amount: null }]).twr, null);
});
test('both windows use their own boundaries, profit, daily series and Dietz base', async () => {
  const now = Date.now();
  const history = Array.from({ length: 365 }, (_, i) => ({
    time: now - (365 - i) * DAY,
    value: i < 335 ? 80 : i === 364 ? 150 : 100,
  }));
  const call = async method => {
    if (method === 'GetPortfolio') return { totalAmountPortfolio: { currency: 'rub', units: '75' } };
    assert.equal(method, 'GetOperationsByCursor');
    return { items: [], hasNext: false };
  };
  const data = await measure(call, { history, ids: ['a'] }, ['a']);
  assert.deepEqual(data.profits, [-25, -5]);
  assert.deepEqual(data.returns, [-25, -6.25]);
  assert.deepEqual(data.twr, [-25, -6.25]);
  assert.deepEqual(data.dailySum, [0, 25]);
  const text = statusText(data);
  for (const name of ['TWR', 'Modified Dietz', 'Сумма дневных', 'Прибыль'])
    assert.equal(text.split(name).length, 3);
  assert.equal(needsUpdate({ ...data, twr: undefined }, now), true);
});
test('unfunded period starts at the first positive balance only before investing', () => {
  const data = dailyReturns(points(0, 0, 100, 120), []);
  assert.equal(data.firstValue, 2);
  near(data.twr, 20);
  near(data.sum, 20);
  assert.equal(dailyReturns(points(100, 0, 10), []).twr, null);
});
test('sub-kopeck residuals before funding cannot inflate TWR', () => {
  const d = dailyReturns(points(1e-8, 1e-8, 2, 102, 112.2), [{ time: 3, amount: 100 }]);
  near(d.twr, 10);
  near(d.sum, 10);
  assert.equal(d.firstValue, 2);
  near(dailyReturns(points(0.01, 0.02), []).twr, 100);
});
test('leverage amplifies gains and losses on net equity without a cap', () => {
  near(dailyReturns(points(100, 78), []).twr, -22);
  near(dailyReturns(points(100, 320), []).twr, 220);
});
