import test from 'node:test';
import assert from 'node:assert/strict';
import { AccessError, ServiceError } from '../src/transport.mjs';
import { DAY, measure, tag, needsUpdate } from '../src/portfolio/returns.mjs';
import { reconstruct } from '../src/portfolio/history.mjs';
import { statusText, receipt } from '../src/telegram/messages.mjs';

const money = units => ({ units: String(units), nano: 0, currency: 'rub' });
const asset = (instrumentType, quantity, price) => ({
  instrumentType,
  ticker: 'TEST',
  instrumentUid: instrumentType,
  quantity: money(quantity),
  currentPrice: money(price),
});
const cash = q => ({ ...asset('currency', q, 1), ticker: 'RUB' });
const at = Date.parse('2026-11-12T19:00:00Z');
const candle = (time, price) => ({ time, isComplete: true, close: money(price) });
const book = [{ totalAmountPortfolio: money(340), positions: [cash(100), asset('share', 2, 120)] }];

test('reverse trades, coupon, dividend, tax, fee and funding. Use prior close, not future data', async () => {
  const ledger = [
    ['BUY', -120, 1],
    ['SELL', 110, 1],
    ['INPUT', 50],
    ['COUPON', 3],
    ['DIVIDEND', 10],
    ['DIVIDEND_TAX', -1],
    ['BROKER_FEE', -2],
  ].map(([kind, units, quantity]) => ({
    kind,
    payment: money(units),
    quantity,
    uid: 'share',
    type: 'share',
    time: at + 1,
  }));
  const call = async () => ({ candles: [candle('2026-11-13', 111), candle('2026-11-11', 100)] });
  assert.equal(await reconstruct(call, book, ledger, at), 250);
});

test('a one-kopeck residual after withdrawal does not break annual TWR on reinvestment', async t => {
  t.mock.method(Date, 'now', () => at);
  const portfolio = { positions: [cash(100)], totalAmountPortfolio: money(100) };
  const items = [
    {
      type: 'OPERATION_TYPE_INPUT',
      date: new Date(at - 100 * DAY),
      payment: { ...money(100), nano: 10000000 },
    },
    { type: 'OPERATION_TYPE_OUTPUT', date: new Date(at - 200 * DAY), payment: money(-200) },
  ];
  const call = async method => {
    if (method === 'GetPortfolio') return portfolio;
    assert.equal(method, 'GetOperationsByCursor');
    return { items, hasNext: false };
  };
  const data = await measure(call, {}, ['a']);
  assert.equal(data.twr[0], 0);
  assert.ok(Number.isFinite(data.twr[1]));
  assert.ok(Math.abs(data.twr[1] - ((200 / 199.99) * (100 / 100.01) - 1) * 100) < 1e-10);
  assert.ok(Number.isFinite(data.dailySum[1]));
});

test('the negative balance limit stays at one kopeck, even after large offsetting payments', async () => {
  const empty = [{ positions: [], totalAmountPortfolio: money(0) }];
  const balance = nano =>
    reconstruct(
      assert.fail,
      empty,
      [
        { kind: 'INPUT', time: at + 2, payment: { ...money(100000000), nano } },
        { kind: 'OUTPUT', time: at + 1, payment: money(-100000000) },
      ],
      at
    );
  assert.equal(await balance(10000000), 0);
  assert.equal(await balance(10000001), null);
});

test('before midnight UTC use the last available close within ten Moscow dates', async () => {
  const early = Date.parse('2026-11-12T00:10:00+03:00');
  const next = candle('2026-11-12T00:00:00Z', 110);
  const prior = candle('2026-11-11T00:00:00Z', 90);
  const oldest = candle('2026-11-02T00:00:00Z', 80);
  const expired = candle('2026-11-01T00:00:00Z', 70);
  const value = candles => reconstruct(async () => ({ candles }), book, [], early);
  assert.equal(await value([next, oldest, prior]), 100 + 2 * 90);
  assert.equal(await value([next, { ...prior, isComplete: false }, oldest]), 100 + 2 * 80);
  assert.equal(await value([expired, next]), null);
});

test('access errors from market data abort measurement instead of reporting missing history', async () => {
  const call = async method => {
    if (method === 'GetPortfolio') return book[0];
    if (method === 'GetOperationsByCursor') return { items: [], hasNext: false };
    assert.equal(method, 'GetCandles');
    throw new AccessError();
  };
  await assert.rejects(measure(call, {}, ['a']), AccessError);
});

test('a missing quote cannot mask a simultaneous access error for bond interest', async () => {
  const portfolio = {
    positions: [asset('share', 1, 5), asset('bond', 1, 90)],
    totalAmountPortfolio: money(95),
  };
  const call = async (method, body) => {
    if (method === 'GetAccruedInterests') throw new AccessError();
    return { candles: body.instrumentId === 'share' ? [] : [candle('2026-11-12', 90)] };
  };
  await assert.rejects(reconstruct(call, [portfolio], [], at), AccessError);
});

test('encrypted-profile marks survive restarts, refresh after a day and never cross accounts', async t => {
  let now = at;
  t.mock.method(Date, 'now', () => now);
  const candles = Array.from({ length: 400 }, (_, i) =>
    candle(new Date(at - i * DAY).toISOString().slice(0, 10), 90)
  );
  const accruedInterests = candles.map(({ time }) => ({ date: time, nominal: money(1000), value: money(5) }));
  let requests = 0,
    failure;
  const call = async method => {
    if (method === 'GetPortfolio')
      return { positions: [asset('bond', 1, 995)], totalAmountPortfolio: money(995) };
    if (method === 'GetOperationsByCursor') return { items: [], hasNext: false };
    requests++;
    if (failure === 'access') throw new AccessError();
    if (failure === method) throw new ServiceError(503);
    if (method === 'GetCandles') return { candles };
    if (failure === 'nominal')
      return { accruedInterests: accruedInterests.map(x => ({ ...x, nominal: undefined })) };
    if (failure === 'empty') return { accruedInterests: [] };
    return { accruedInterests };
  };
  const first = JSON.parse(JSON.stringify(await measure(call, {}, ['a'])));
  assert.ok(first.marks);
  assert.deepEqual(first.profits, [90, 90]);
  assert.equal(requests, 4);
  now += 60_000;
  failure = 'GetAccruedInterests';
  const warm = await measure(call, first, ['a']);
  assert.equal(requests, 4);
  assert.deepEqual(warm.twr, first.twr);
  assert.equal(warm.issue, undefined);
  const other = await measure(call, first, ['b']);
  assert.deepEqual(other.twr, [null, null]);
  assert.equal(other.asOf, undefined);
  assert.equal(other.marks, undefined);
  now = at + DAY;
  const stale = await measure(call, warm, ['a']);
  assert.equal(stale.asOf, at + 60_000);
  assert.equal(stale.history.at(-1).time, now);
  assert.deepEqual(stale.twr, first.twr);
  assert.equal(stale.issue.stage, 'interest');
  assert.match(statusText(stale), /TEST · нет НКД за .*HTTP 503/);
  assert.doesNotMatch(JSON.stringify(receipt(stale)), /TEST|НКД|503/);
  now += 60000;
  for (const [mode, stage] of [
    ['GetCandles', 'close'],
    ['nominal', 'nominal'],
    ['empty', 'interest'],
  ]) {
    failure = mode;
    const retry = await measure(call, stale, ['a']);
    assert.equal(retry.issue.stage, stage);
    assert.equal(retry.asOf, stale.asOf);
  }
  failure = 'access';
  await assert.rejects(measure(call, stale, ['a']), AccessError);
  now += 2 * 3600000;
  failure = 'GetCandles';
  const expired = await measure(call, stale, ['a']);
  assert.equal(expired.asOf, undefined);
  assert.deepEqual(expired.twr, [null, null]);
  failure = undefined;
  const restored = await measure(call, stale, ['a']);
  assert.equal(restored.asOf, undefined);
  assert.equal(restored.issue, undefined);
  assert.ok(restored.twr.every(Number.isFinite));
});

test('a previous close still uses the bond accrual of the valuation date in Moscow', async () => {
  const early = Date.parse('2026-11-12T00:10:00+03:00');
  const portfolio = { positions: [asset('bond', 1, 900)], totalAmountPortfolio: money(900) };
  const call = async method =>
    method === 'GetCandles'
      ? { candles: [candle('2026-11-12', 100), candle('2026-11-11', 90)] }
      : {
          accruedInterests: [
            { date: '2026-11-11', nominal: money(900), value: money(3) },
            { date: '2026-11-12', nominal: money(900), value: money(5) },
          ],
        };
  assert.equal(await reconstruct(call, [portfolio], [], early), 815);
});

test('value fully sold historical bonds at historical nominal plus accrued interest', async () => {
  const call = async method =>
    method === 'GetCandles'
      ? { candles: [candle('2026-11-12', 97)] }
      : { accruedInterests: [{ date: '2026-11-12', nominal: money(900), value: money(5) }] };
  const portfolio = [{ positions: [cash(1800)], totalAmountPortfolio: money(1800) }];
  const sale = { kind: 'SELL', payment: money(1800), uid: 'bond', type: 'bond', quantity: 2, time: at + 1 };
  assert.equal(await reconstruct(call, portfolio, [sale], at), 2 * (873 + 5));
});
test('reject unreliable history without partial sums', async () => {
  assert.equal(await reconstruct(async () => ({ candles: [] }), book, [], at), null);
  for (const entry of [
    { kind: 'INPUT_SECURITIES' },
    { kind: 'INPUT', payment: { ...money(1), currency: 'usd' } },
    { kind: 'BUY', quantity: 3, type: 'share', uid: 'share', payment: money(-20) },
  ]) {
    assert.equal(
      await reconstruct(
        async () => ({ candles: [candle('2026-11-12', 99)] }),
        book,
        [{ time: at + 1, ...entry }],
        at
      ),
      null
    );
  }
});
test('first connection uses both historical closes and later prefers actual snapshots independently', async () => {
  const end = Date.parse('2026-12-12T19:05:00Z');
  const saved = Date.now;
  Date.now = () => end;
  try {
    let count = 0;
    async function call(method, b) {
      if (method === 'GetAccounts')
        return {
          accounts: [
            { id: 'a', accessLevel: 'ACCOUNT_ACCESS_LEVEL_READ_ONLY', type: 'ACCOUNT_TYPE_TINKOFF' },
          ],
        };
      if (method === 'GetPortfolio') return book[0];
      if (method === 'GetOperationsByCursor') return { items: [], hasNext: false };
      count++;
      return {
        candles: ['2026-11-12', '2025-12-12'].map(date => candle(date, date === '2026-11-12' ? 100 : 150)),
      };
    }
    const first = await measure(call, {});
    assert.equal(count, 2);
    assert.deepEqual(first.estimated, [true, true]);
    assert.equal(tag(first.returns), 'М+13.3% Г-15.0%');
    assert.match(statusText(first), /Прибыль — \+40,00\s₽\nTWR — \+13\.33%\nModified Dietz — \+13\.33%/);
    assert.deepEqual(receipt(first).values, ['+13.33%', '-15.00%']);
    const next = await measure(call, { ids: ['a'], history: [{ time: end - 30 * DAY, value: 340 }] });
    assert.equal(count, 4);
    assert.deepEqual(next.estimated, [false, true]);
    assert.deepEqual(next.returns, [0, -15]);
    assert.equal(next.history.length, 2);
  } finally {
    Date.now = saved;
  }
});
test('migrate an existing account immediately, then refresh every 15 minutes', () => {
  const time = Date.parse('2026-12-12T20:02:25Z');
  const record = { history: [{ time }] };
  assert.equal(needsUpdate(record, time), true);
  record.estimated = [true, true];
  assert.equal(needsUpdate(record, time), true);
  record.profits = [5, 10];
  assert.equal(needsUpdate(record, time + 1000), false);
  assert.equal(needsUpdate(record, time + 899999), false);
  const due = time + 900000;
  assert.equal(needsUpdate(record, due), true);
  record.history.push({ time: due });
  assert.equal(needsUpdate(record, due + 60000), false);
});
test('net different trading modes by position, query historical prices by instrument', async () => {
  const pos = { ...asset('share', 3, 100), positionUid: 'same' };
  const portfolio = { positions: [pos, cash(100)], totalAmountPortfolio: money(400) };
  const traded = {
    type: 'OPERATION_TYPE_BUY',
    instrumentUid: 'other',
    positionUid: 'same',
    instrumentType: 'share',
    quantityDone: '2',
    payment: money(-180),
    date: new Date(Date.now() - 60 * DAY).toISOString(),
  };
  const call = async (method, body) => {
    if (method === 'GetPortfolio') return portfolio;
    if (method === 'GetOperationsByCursor')
      return { items: body.operationTypes ? [] : [traded], hasNext: false };
    assert.equal(method, 'GetCandles');
    assert.ok(['share', 'other'].includes(body.instrumentId));
    return {
      candles:
        body.instrumentId === 'share' && Date.parse(body.to) < Date.now() - 300 * DAY
          ? []
          : [30, 365].map(n => candle(new Date(Date.now() - (n + 1) * DAY).toISOString(), 80)),
    };
  };
  const data = await measure(call, {}, ['a']);
  assert.deepEqual(data.profits, [60, 40]);
  assert.deepEqual(data.reasons, [null, null]);
  assert.equal(needsUpdate(data, Date.now()), false);
  traded.positionUid = 'different';
  const invalid = await measure(call, {}, ['a']);
  assert.equal(invalid.returns[1], null);
  assert.equal(invalid.reasons[1], 'quantity');
  assert.match(statusText(invalid), /не сходится количество бумаг/);
  assert.equal(needsUpdate(invalid, invalid.history[0].time), false);
  delete invalid.reasons;
  assert.equal(needsUpdate(invalid, invalid.history[0].time), true);
});

const listing = uid => ({
  uid,
  positionUid: uid + '-position',
  instrumentType: 'share',
  currency: 'rub',
  assetUid: 'common',
  isin: 'RU0000000001',
});

test('a change of listing keeps both periods and reuses confirmed quotes after the purchase', async t => {
  t.mock.method(Date, 'now', () => at);
  const portfolio = {
    positions: [cash(100), { ...asset('share', 2, 110), positionUid: 'share-position' }],
    totalAmountPortfolio: money(320),
  };
  const trade = {
    type: 'OPERATION_TYPE_BUY',
    instrumentType: 'share',
    instrumentUid: 'old',
    positionUid: 'old-position',
    quantityDone: '2',
    payment: money(-200),
    date: new Date(at - 60 * DAY).toISOString(),
  };
  const lookups = [];
  const call = async (method, body) => {
    if (method === 'GetPortfolio') return portfolio;
    if (method === 'GetOperationsByCursor')
      return { items: body.operationTypes ? [] : [trade], hasNext: false };
    if (method === 'GetInstrumentBy') {
      lookups.push(body.id);
      return { instrument: listing(body.id) };
    }
    assert.equal(method, 'GetCandles');
    return {
      candles:
        body.instrumentId === 'old'
          ? Array.from({ length: 61 }, (_, i) =>
              candle(new Date(at - (i + 1) * DAY).toISOString().slice(0, 10), 100)
            )
          : [],
    };
  };
  const result = await measure(call, {}, ['a']);
  assert.deepEqual(lookups.sort(), ['old', 'share']);
  assert.deepEqual(result.profits, [20, 20]);
  for (const pair of [result.twr, result.dailySum, result.returns]) {
    for (const value of pair) assert.ok(Math.abs(value - (100 * 20) / 300) < 1e-8);
  }
});

test('a different listing needs one verified match on the same account', async () => {
  const pos = { ...asset('share', 3, 100), positionUid: 'share-position' };
  const portfolio = { accountId: 'a', positions: [pos], totalAmountPortfolio: money(300) };
  const buy = {
    accountId: 'a',
    time: at + 1,
    kind: 'BUY',
    type: 'share',
    quantity: 2,
    uid: 'old',
    positionUid: 'old-position',
    payment: money(-180),
  };
  const quote = changes => async (method, body) => {
    if (method === 'GetCandles') return { candles: [candle('2026-11-11', 90)] };
    return { instrument: { ...listing(body.id), ...(body.id === 'old' ? changes : {}) } };
  };
  assert.equal(await reconstruct(quote({}), [portfolio], [buy], at), 270);
  for (const changes of [
    { isin: 'RU0000000002' },
    { isin: '' },
    { assetUid: 'other' },
    { currency: 'usd' },
    { positionUid: 'different' },
    { instrumentType: 'bond' },
  ]) {
    assert.equal(await reconstruct(quote(changes), [portfolio], [buy], at), null);
  }
  const other = { ...pos, instrumentUid: 'other', positionUid: 'other-position' };
  const ambiguous = { ...portfolio, positions: [pos, other], totalAmountPortfolio: money(600) };
  assert.equal(await reconstruct(quote({}), [ambiguous], [buy], at), null);
  assert.equal(await reconstruct(quote({}), [portfolio], [{ ...buy, accountId: 'b' }], at), null);
  assert.equal(
    await reconstruct(quote({}), [portfolio], [{ ...buy, accountId: 'b', positionUid: pos.positionUid }], at),
    null
  );
  await assert.rejects(
    reconstruct(
      async () => {
        throw new AccessError();
      },
      [portfolio],
      [buy],
      at
    ),
    AccessError
  );
});

test('a trade under another mode can account for the entire current position', async () => {
  const pos = { ...asset('share', 2, 100), positionUid: 'same' };
  const trades = [
    {
      time: at + 1,
      kind: 'BUY',
      quantity: 2,
      uid: 'second',
      type: 'share',
      positionUid: 'same',
      payment: money(-170),
    },
  ];
  assert.equal(
    await reconstruct(
      async () => assert.fail('no residual holding'),
      [{ positions: [pos], totalAmountPortfolio: money(200) }],
      trades,
      at
    ),
    170
  );
});
test('fractional foreign cash uses the last available RUB close, not future prices', async () => {
  const fx = { ...asset('currency', 2, 100), ticker: 'FX', quantity: { units: '2', nano: 500000000 } };
  const rows = [{ positions: [cash(50), fx], totalAmountPortfolio: money(300) }];
  const price = async (method, body) => {
    assert.equal(method, 'GetCandles');
    assert.equal(body.instrumentId, 'currency');
    return { candles: [candle('2026-11-13', 140), candle('2026-11-11', 90), candle('2026-11-10', 80)] };
  };
  assert.equal(await reconstruct(price, rows, [], at), 275);
  const trade = {
    time: at + 1,
    type: 'currency',
    uid: 'currency',
    kind: 'BUY',
    quantity: 1,
    payment: money(-100),
  };
  assert.equal(await reconstruct(price, rows, [trade], at), 285);
  const sparse = async () => ({
    candles: [candle('2026-10-25', 70), candle('2026-10-28', 90), candle('2026-09-10', 10)],
  });
  assert.equal(await reconstruct(sparse, rows, [], at), 250);
  assert.equal(await reconstruct(async () => ({ candles: [] }), rows, [], at), null);
});
test('closed and cross-period futures reverse only variation margin and fees, never contract notional', async () => {
  const rows = [{ positions: [cash(115)], totalAmountPortfolio: money(115) }];
  const op = (kind, amount) => ({
    time: at + 1,
    kind,
    payment: money(amount),
    type: 'futures',
    quantity: 1,
    uid: 'future',
  });
  const ledger = [
    op('BUY', -1000),
    op('SELL', 1200),
    op('ACCRUING_VARMARGIN', 20),
    op('WRITING_OFF_VARMARGIN', -3),
    op('BROKER_FEE', -2),
  ];
  const noQuotes = async () => assert.fail();
  assert.equal(await reconstruct(noQuotes, rows, ledger, at), 100);
  assert.equal(await reconstruct(noQuotes, rows, ledger.slice(1), at), 100);
});
test('existing currency gaps are retried once after upgrade', () => {
  const p = {
    estimated: [false, false],
    profits: [null, null],
    reasons: ['currency', 'currency'],
    history: [{ time: at }],
  };
  assert.equal(needsUpdate(p, at), true);
  assert.equal(needsUpdate({ ...p, fxChecked: true }, at), false);
});
test('only an unchanged zero mark can survive empty history, never a service error', async () => {
  const rows = [{ positions: [cash(150), asset('share', 2, 0)], totalAmountPortfolio: money(150) }];
  const empty = async () => ({ candles: [] });
  assert.equal(await reconstruct(empty, rows, [], at), 150);
  assert.equal(
    await reconstruct(
      async () => {
        throw new Error('unavailable');
      },
      rows,
      [],
      at
    ),
    null
  );
  assert.equal(await reconstruct(async () => ({ candles: [candle('2026-11-11', 20)] }), rows, [], at), 190);
  const trade = { time: at + 1, kind: 'SELL', uid: 'share', type: 'share', payment: money(1), quantity: 1 };
  assert.equal(await reconstruct(empty, rows, [trade], at), null);
});
test('borrowed rubles reduce equity once and margin fees remain expenses', async () => {
  const rows = [{ positions: [cash(-102), asset('share', 2, 90)], totalAmountPortfolio: money(78) }];
  const op = { time: at + 1, kind: 'MARGIN_FEE', payment: money(-2) };
  const call = async () => ({ candles: [candle('2026-11-12', 100)] });
  assert.equal(await reconstruct(call, rows, [op], at), 100);
});
