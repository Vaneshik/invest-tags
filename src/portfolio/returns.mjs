import { dailyReturns, priceHistory } from './daily.mjs';
import { historyAwards } from './badges.mjs';
import { reconstruct } from './history.mjs';
import { marketMarks } from './marks.mjs';
import { AccessError } from '../transport.mjs';

export const DAY = 86400000;
export const day = t => Math.floor((t + 3 * 3600000) / DAY);
export const REFRESH_MS = 15 * 60_000;
export const MAX_AGE = 26 * 3600000;
export const calculatedAt = data => data.asOf ?? data.history.at(-1)?.time;
export function needsUpdate(data, now) {
  if (data.recalculate) return true;
  if (data.paused) return now - (data.checked ?? 0) >= REFRESH_MS;
  if (data.asOf) return now - data.checked >= REFRESH_MS || now - data.asOf >= MAX_AGE;
  if (data.returns && (!Array.isArray(data.twr) || !Array.isArray(data.dailySum))) return true;
  if (data.reasons?.includes('currency') && !data.fxChecked) return true;
  if (!data.estimated || !data.profits || (!data.reasons && data.returns?.includes(null))) return true; // one-time upgrade of pre-backfill records
  return now - (data.history.at(-1)?.time ?? 0) >= REFRESH_MS;
}
export async function accounts(call) {
  const { accounts } = await call('GetAccounts', { status: 'ACCOUNT_STATUS_OPEN' });
  if (!Array.isArray(accounts)) throw new Error('Missing accounts');
  if (!accounts.length || accounts.some(a => !a.id || a.accessLevel !== 'ACCOUNT_ACCESS_LEVEL_READ_ONLY'))
    throw new AccessError();
  const ids = accounts
    .filter(a => ['ACCOUNT_TYPE_TINKOFF', 'ACCOUNT_TYPE_TINKOFF_IIS'].includes(a.type))
    .map(a => a.id)
    .sort();
  if (!ids.length || new Set(ids).size !== ids.length) throw new AccessError();
  return ids;
}

function rub(m) {
  if (m?.currency?.toLowerCase() !== 'rub' || !/^-?\d+$/.test(m.units) || !Number.isInteger(m.nano ?? 0))
    throw new Error('Invalid money');
  return Number(m.units) + (m.nano ?? 0) / 1e9;
}

export async function snapshot(call, ids, portfolios = []) {
  let value = 0;
  const balances = [];
  for (const accountId of ids) {
    const portfolio = await call('GetPortfolio', { accountId, currency: 'RUB' });
    const balance = rub(portfolio.totalAmountPortfolio);
    balances.push(balance);
    value += balance;
    portfolios.push({ ...portfolio, accountId });
  }
  return { time: Date.now(), value, balances };
}

const inputs = ['INPUT', 'INPUT_SWIFT', 'INPUT_ACQUIRING', 'INP_MULTI'];
// A card dividend leaves the measured portfolio. Ordinary coupons and
// dividends stay in the NAV, including when their proceeds are reinvested.
const outputs = ['OUTPUT', 'OUTPUT_SWIFT', 'OUTPUT_ACQUIRING', 'OUT_MULTI', 'DIV_EXT'];
const uncertain = [
  'INPUT_SECURITIES',
  'OUTPUT_SECURITIES',
  'TRANS_IIS_BS',
  'TRANS_BS_BS',
  'BUY_CARD',
  'SELL_CARD',
  'OTHER',
  'UNSPECIFIED',
];
const payouts = ['COUPON', 'DIVIDEND', 'DIV_EXT'];

async function* operations(call, ids, from, to, kinds) {
  const operationTypes = kinds?.map(x => 'OPERATION_TYPE_' + x);
  for (const accountId of ids) {
    let cursor = '';
    const seen = new Set();
    const processed = new Set();
    do {
      if (seen.has(cursor) || seen.size >= 100) throw new Error('Pagination');
      seen.add(cursor);
      const page = await call('GetOperationsByCursor', {
        accountId,
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        cursor,
        limit: 1000,
        state: 'OPERATION_STATE_EXECUTED',
        operationTypes,
        withoutTrades: true,
      });
      if (!Array.isArray(page.items) || typeof page.hasNext !== 'boolean') throw new Error('Page');
      for (const op of page.items) {
        if (op.state && op.state !== 'OPERATION_STATE_EXECUTED') continue;
        const time = Date.parse(op.date);
        if (!Number.isFinite(time)) throw new Error('Date');
        if (time <= from || time > to) continue;
        const kind = op.type?.replace(/^OPERATION_TYPE_/, '');
        if (kinds && !kinds.includes(kind)) throw new Error('Unexpected operation');
        if (op.id && processed.has(op.id)) continue;
        if (op.id) processed.add(op.id);
        yield {
          accountId,
          id: op.id,
          time,
          kind,
          payment: op.payment,
          uid: op.instrumentUid,
          positionUid: op.positionUid,
          type: op.instrumentType,
          quantity: Number(op.quantityDone),
        };
      }
      if (page.hasNext && !page.nextCursor) throw new Error('Cursor');
      cursor = page.hasNext ? page.nextCursor : '';
    } while (cursor);
  }
}

export async function flows(call, ids, from, to) {
  const result = [];
  for await (const { time, kind, payment } of operations(call, ids, from, to, [
    ...inputs,
    ...outputs,
    ...uncertain,
  ])) {
    const sign = inputs.includes(kind) ? 1 : outputs.includes(kind) ? -1 : 0;
    const amount = sign && payment?.currency?.toLowerCase() === 'rub' ? sign * Math.abs(rub(payment)) : null;
    result.push({ time, amount, ...(amount === null ? { reason: sign ? 'currency' : 'transfer' } : {}) });
  }
  return result;
}

// Private cash report, not a component to add to the Dietz percentage.
export async function income(call, ids, to = Date.now(), stats) {
  if (stats) stats.dividends = 0;
  const periods = [30, 365].map(days => ({ days, totals: {} }));
  for await (const { id, time, kind, payment } of operations(call, ids, to - 365 * DAY, to, payouts)) {
    if (
      !/^[a-z]{3}$/i.test(payment?.currency ?? '') ||
      !/^-?\d+$/.test(payment.units) ||
      !Number.isInteger(payment.nano ?? 0)
    )
      throw new Error('Invalid payout');
    const currency = payment.currency.toUpperCase();
    const raw = BigInt(payment.units) * 1000000000n + BigInt(payment.nano ?? 0);
    const amount = kind === 'DIV_EXT' && raw < 0n ? -raw : raw;
    if (stats && id && kind === 'DIVIDEND' && raw > 0n) stats.dividends++;
    for (const { days, totals } of periods) {
      if (time <= to - days * DAY) continue;
      const byCurrency = (totals[kind] ??= {});
      byCurrency[currency] = (byCurrency[currency] ?? 0n) + amount;
    }
  }
  return periods;
}

// Modified Dietz across the combined portfolio, with time-weighted cash flows.
export function dietz(start, end, operations) {
  return performanceFor(start, end, operations)?.percent ?? null;
}

function performanceFor(start, end, operations) {
  if (!start || end.time <= start.time) return null;
  let net = 0,
    capital = start.value;
  let capitalScale = Math.abs(start.value),
    profitScale = capitalScale + Math.abs(end.value);
  let count = 0;
  for (const { time, amount } of operations) {
    if (time <= start.time || time > end.time) continue;
    if (!Number.isFinite(amount)) return null;
    const weighted = (amount * (end.time - time)) / (end.time - start.time);
    net += amount;
    capital += weighted;
    capitalScale += Math.abs(weighted);
    profitScale += Math.abs(amount);
    count++;
  }
  // Cancellation can leave a tiny nonzero base or profit. Bound roundoff
  // relative to the terms being summed, so small portfolios still work.
  const tolerance = Number.EPSILON * (count + 3);
  if (!Number.isFinite(profitScale)) return null;
  const raw = end.value - start.value - net;
  const profit = Math.abs(raw) <= tolerance * profitScale ? 0 : raw;
  const pct = capital > tolerance * capitalScale ? (100 * profit) / capital : null;
  return { profit, percent: Number.isFinite(pct) ? pct : null };
}

// A change of token alone must not reset history. When accounts are removed,
// retain snapshots only if all remaining balances were recorded separately.
export function rebaseHistory(prior, ids) {
  if (!prior.ids?.length) return [];
  if (JSON.stringify(prior.ids) === JSON.stringify(ids)) return prior.history;
  const indexes = ids.map(id => prior.ids.indexOf(id));
  if (indexes.includes(-1)) return [];
  return prior.history
    .filter(s => s.balances?.length === prior.ids.length)
    .map(s => {
      const balances = indexes.map(i => s.balances[i]);
      return { time: s.time, balances, value: balances.reduce((total, x) => total + x, 0) };
    });
}

async function identifyIssue(call, portfolios, detail, time) {
  const { uid, at, stage, status } = detail;
  const issue = { time, at, stage, status };
  if (!uid) return issue;
  let ticker = portfolios.flatMap(p => p.positions).find(p => p.instrumentUid === uid)?.ticker;
  if (!ticker) {
    try {
      const { instrument } = await call('GetInstrumentBy', { idType: 'INSTRUMENT_ID_TYPE_UID', id: uid });
      if (instrument?.uid === uid) ticker = instrument.ticker;
    } catch (e) {
      if (e instanceof AccessError) throw e;
    }
  }
  if (typeof ticker === 'string' && /^[A-Za-z0-9._-]{1,24}$/.test(ticker)) issue.ticker = ticker;
  return issue;
}

export async function measure(call, old, verifiedIds) {
  const ids = verifiedIds ?? (await accounts(call));
  const portfolios = [];
  const current = await snapshot(call, ids, portfolios);
  const prior = rebaseHistory(old, ids);
  const end = current;
  const history = prior.filter(s => day(s.time) >= day(end.time) - 365 && day(s.time) < day(end.time));
  const windows = [30, 365];
  const starts = windows.map(n => history.find(s => day(end.time) - day(s.time) === n));
  const targets = windows.map((n, i) => starts[i]?.time ?? end.time - n * DAY);
  const ops = await flows(call, ids, targets[1], end.time);
  const estimated = [false, false];
  const reasons = targets.map(t => ops.find(o => o.time > t && o.amount === null)?.reason ?? null);
  const today = day(end.time);
  const byDay = new Map(history.map(s => [day(s.time), s]));
  const series = windows.map((n, i) =>
    Array.from({ length: n + 1 }, (_, k) => (k === n ? end : byDay.get(today - n + k)))
  );
  const missing = targets.filter((_, i) => !reasons[i] && series[i].some(s => !s));
  const same = JSON.stringify(old.ids) === JSON.stringify(ids);
  const marks = marketMarks(same ? old.marks : undefined, end.time);
  const gaps = [];
  let issue;
  if (missing.length && portfolios.every(p => Array.isArray(p.positions))) {
    try {
      const ledger = [];
      for await (const op of operations(call, ids, Math.min(...missing), current.time)) ledger.push(op);
      const prices = priceHistory(call, today * DAY);
      const reconstructed = new Map();
      // Resolve older listings first so both windows can use their quotes.
      const aliases = new Map();
      for (let i = windows.length - 1; i >= 0; i--) {
        const n = windows[i];
        if (reasons[i]) continue;
        for (let k = 0; k < n; k++) {
          if (series[i][k]) continue;
          const time = k === 0 ? targets[i] : (today - n + k + 1) * DAY - 3 * 3600000 - 1;
          if (!reconstructed.has(time)) {
            let reason, detail;
            const value = await reconstruct(
              prices,
              portfolios,
              ledger,
              time,
              (code, failure) => {
                reason = code;
                detail = failure;
              },
              aliases,
              marks
            );
            reconstructed.set(time, { value, reason, detail });
          }
          const { value, reason, detail } = reconstructed.get(time);
          if (detail) gaps[i] ??= detail;
          if (value != null) {
            series[i][k] = { time, value };
            if (k === 0) {
              starts[i] = series[i][k];
              estimated[i] = true;
            }
          } else if (k === 0) {
            reasons[i] = reason;
            break;
          }
        }
      }
      const detail = gaps.find(Boolean);
      if (detail) issue = await identifyIssue(prices, portfolios, detail, end.time);
    } catch (e) {
      if (e instanceof AccessError) throw e;
      issue = { stage: 'operations', time: end.time, status: e.status };
      for (const [i, points] of series.entries()) if (!reasons[i] && points.some(p => !p)) gaps[i] = issue;
      console.warn('История операций недоступна.');
    }
  }
  const daily = series.map(points => dailyReturns(points, ops));
  const since = same ? (old.trackingSince ?? history[0]?.time ?? end.time) : end.time;
  const results = starts.map(s => performanceFor(s, end, ops));
  const returns = results.map(r => r?.percent ?? null);
  const profits = results.map(r => r?.profit ?? null);
  const result = {
    ids,
    history: [...history, end],
    marks: marks.pack(),
    issue,
    trackingSince: since,
    historyAwards: historyAwards([...history.filter(p => p.time >= since), end], ops),
    fullPeriod: series.map(
      (points, i) => points.every(Boolean) && !daily[i].firstValue && points[0].value > 0
    ),
    returns,
    profits,
    twr: daily.map(d => d.twr),
    dailySum: daily.map(d => d.sum),
    dailyFrom: daily.map(d => d.firstValue ?? null),
    fxChecked: true,
    reasons: returns.map((pct, i) =>
      pct != null ? null : (reasons[i] ?? (starts[i] ? 'capital' : 'history'))
    ),
    estimated: estimated.map((x, i) => x && profits[i] != null),
  };
  // Keep the entire report on one timestamp. New observed balances still
  // belong in history, even when a historical quote failed this time.
  if (same && !old.paused && !old.recalculate && old.twr && issue) {
    const lost = windows.map((_, i) => Number.isFinite(old.twr[i]) && result.twr[i] == null);
    const asOf = calculatedAt(old);
    if (lost.some(Boolean) && lost.every((v, i) => !v || gaps[i]) && end.time - asOf < MAX_AGE) {
      result.asOf = asOf;
      for (const key of [
        'twr',
        'returns',
        'profits',
        'dailySum',
        'dailyFrom',
        'estimated',
        'fullPeriod',
        'historyAwards',
        'reasons',
      ])
        result[key] = old[key];
    }
  }
  return result;
}

export function tag(returns) {
  if (returns.every(x => x == null)) return '';
  for (const digits of [1, 0]) {
    const text = returns
      .map((x, i) => {
        const prefix = i ? 'Г' : 'М';
        if (x == null) return prefix + '—';
        return prefix + (x < 0 ? '' : '+') + x.toFixed(digits) + '%';
      })
      .join(' ');
    if (text.length <= 16) return text;
  }
  return '';
}
