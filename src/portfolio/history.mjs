import { AccessError } from '../transport.mjs';

const DAY = 86400000;
const trades = new Set(['BUY', 'SELL', 'BUY_MARGIN', 'SELL_MARGIN']);
const cashOnly = new Set([
  'INPUT',
  'INPUT_SWIFT',
  'INPUT_ACQUIRING',
  'INP_MULTI',
  'OUTPUT',
  'OUTPUT_SWIFT',
  'OUTPUT_ACQUIRING',
  'OUT_MULTI',
  'COUPON',
  'DIVIDEND',
  'DIVIDEND_TRANSFER',
  'OVERNIGHT',
  'ACCRUING_VARMARGIN',
  'WRITING_OFF_VARMARGIN',
  'BROKER_FEE',
  'SERVICE_FEE',
  'MARGIN_FEE',
  'SUCCESS_FEE',
  'CASH_FEE',
  'OUT_FEE',
  'OUT_STAMP_DUTY',
  'ADVICE_FEE',
  'OTHER_FEE',
  'TRACK_MFEE',
  'TRACK_PFEE',
  'OUTPUT_PENALTY',
  'BOND_TAX',
  'TAX',
  'DIVIDEND_TAX',
  'TAX_CORRECTION',
  'BENEFIT_TAX',
  'TAX_CORRECTION_COUPON',
  'TAX_PROGRESSIVE',
  'BOND_TAX_PROGRESSIVE',
  'DIVIDEND_TAX_PROGRESSIVE',
  'BENEFIT_TAX_PROGRESSIVE',
  'TAX_CORRECTION_PROGRESSIVE',
]);

function number(x) {
  if (x == null || !/^-?\d+$/.test(x.units) || !Number.isInteger(x.nano ?? 0)) throw new Error('Quotation');
  return Number(x.units) + (x.nano ?? 0) / 1e9;
}
function rub(x) {
  if (x?.currency?.toLowerCase() !== 'rub') throw new Error('Currency');
  return number(x);
}

// Reverse executed trades in units, not lots. Payment already includes bond
// accrued interest. Commissions, tax and income have their own signed payments.
function holdings(portfolios, ledger, at) {
  let cash = 0;
  const assets = new Map();
  // A position can trade under several instrument IDs (different trading modes).
  // Net units by position, but use an actual instrument ID to request quotes.
  function add(uid, type, quantity, positionUid, zeroMark = false) {
    const currency = type === 'currency';
    if (
      !uid ||
      (!currency && !['share', 'etf', 'bond'].includes(type)) ||
      !(currency ? Number.isFinite(quantity) : Number.isSafeInteger(quantity))
    )
      throw new Error('Unsupported asset');
    const key = positionUid ? 'position:' + positionUid : 'instrument:' + uid;
    const entry = assets.get(key) ?? { uid, type, quantity: 0, alternatives: new Set() };
    if (uid !== entry.uid) entry.alternatives.add(uid);
    if (entry.type !== type) throw new Error('Instrument changed');
    entry.zeroMark = (entry.zeroMark ?? true) && zeroMark;
    entry.quantity += quantity;
    assets.set(key, entry);
  }
  for (const p of portfolios) {
    let check = 0;
    for (const pos of p.positions) {
      const qty = number(pos.quantity);
      const price = rub(pos.currentPrice);
      if (pos.instrumentType === 'currency' && (pos.ticker === 'RUB' || pos.figi === 'RUB000UTSTOM')) {
        if (price !== 1) throw new Error('FX');
        cash += qty;
      } else {
        add(
          pos.instrumentUid,
          pos.instrumentType,
          qty,
          pos.positionUid,
          price === 0 && !pos.currentNkd?.nano && Number(pos.currentNkd?.units ?? 0) === 0
        );
      }
      check += qty * (price + (pos.currentNkd ? rub(pos.currentNkd) : 0));
    }
    const nav = rub(p.totalAmountPortfolio);
    if (Math.abs(nav - check) > Math.max(1, Math.abs(nav) * 0.001)) throw new Error('Unreconciled NAV');
  }
  for (const { time, kind, payment, uid, positionUid, type, quantity } of ledger) {
    if (time <= at) continue;
    if (kind === 'DIV_EXT') continue; // direct payment outside the portfolio
    if (trades.has(kind)) {
      if (!(quantity > 0)) throw new Error('Missing execution');
      const units = kind.startsWith('BUY') ? -quantity : quantity;
      if (type === 'futures' || type === 'future') {
        // Futures settle through variation margin. Trade notional is not a cash flow.
        // At the start boundary, use the last settled cash balance.
        continue;
      }
      add(uid, type, units, positionUid);
    } else if (!cashOnly.has(kind)) throw new Error('Unsupported movement');
    cash -= rub(payment);
  }
  const positions = [...assets.values()].filter(p => p.quantity !== 0);
  if (positions.some(p => p.quantity < 0)) throw new Error('Short or inconsistent position');
  return { cash, positions };
}

class EmptyHistory extends Error {}

async function closingPrice(call, { uid, type }, at) {
  const date = new Date(at + 3 * 3600000).toISOString().slice(0, 10);
  const midnight = Date.parse(date + 'T00:00:00Z');
  // The Moscow date rolls over three hours before its UTC candle timestamp.
  const cutoff = Math.min(at, midnight);
  const earliest = midnight - (type === 'currency' ? 31 : 10) * DAY;
  const range = {
    instrumentId: uid,
    from: new Date(earliest).toISOString(),
    to: new Date(midnight + DAY - 1).toISOString(),
  };
  const { candles } = await call('GetCandles', { ...range, interval: 'CANDLE_INTERVAL_DAY' });
  if (Array.isArray(candles) && !candles.length) throw new EmptyHistory();
  const completed = candles
    .filter(c => c.isComplete && Date.parse(c.time) <= cutoff && Date.parse(c.time) >= earliest)
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  if (type === 'currency') {
    const rates = completed.filter(c => {
      try {
        return number(c.close) > 0;
      } catch {
        return false;
      }
    });
    if (!rates.length) throw new Error('FX');
    if (Date.parse(rates[0].time) >= midnight - 10 * DAY) return number(rates[0].close);
    // Thinly traded pairs: smooth stale prices using only preceding sessions.
    const recent = rates.slice(0, 5);
    return recent.reduce((sum, c) => sum + number(c.close), 0) / recent.length;
  }
  const price = number(completed[0]?.close);
  if (!(price > 0)) throw new Error('Price');
  if (type !== 'bond') return price;
  const { accruedInterests } = await call('GetAccruedInterests', range);
  const interest = accruedInterests.find(x => x.date.slice(0, 10) === date);
  const nominal = number(interest?.nominal);
  if (!(nominal > 0)) throw new Error('Nominal');
  return (price * nominal) / 100 + number(interest.value);
}

async function positionPrice(call, position, at) {
  let keepZero = position.zeroMark && ['share', 'etf'].includes(position.type);
  for (const uid of [position.uid, ...position.alternatives]) {
    try {
      return await closingPrice(call, { uid, type: position.type }, at);
    } catch (error) {
      if (error instanceof AccessError) throw error;
      if (!(error instanceof EmptyHistory)) keepZero = false;
    }
  }
  // Keep the broker's zero mark only for unchanged units and empty price history.
  if (keepZero) return 0;
  throw new Error('No historical price');
}

export async function reconstruct(call, portfolios, ledger, at, report = () => {}) {
  const fail = code => {
    report(code);
    return null;
  };
  let state;
  try {
    state = holdings(portfolios, ledger, at);
  } catch (error) {
    if (error.message === 'Currency' || error.message === 'FX') return fail('currency');
    if (error.message === 'Unsupported movement') return fail('movement');
    if (error.message === 'Short or inconsistent position') return fail('quantity');
    if (error.message === 'Unreconciled NAV') return fail('balance');
    return fail('positions');
  }
  const { cash, positions } = state;
  let total = cash;
  for (let i = 0; i < positions.length; i += 4) {
    const chunk = positions.slice(i, i + 4);
    // A missing quote must not hide a concurrent authorization failure.
    const prices = await Promise.allSettled(chunk.map(p => positionPrice(call, p, at)));
    const denied = prices.find(p => p.status === 'rejected' && p.reason instanceof AccessError);
    if (denied) throw denied.reason;
    for (const [j, price] of prices.entries()) {
      if (price.status === 'rejected') {
        if (chunk[j].type === 'currency') return fail('currency');
        return fail(chunk[j].type === 'bond' ? 'bond' : 'quote');
      }
      total += chunk[j].quantity * price.value;
    }
  }
  if (!Number.isFinite(total) || total < -0.01) return fail('balance');
  return Math.max(total, 0);
}
