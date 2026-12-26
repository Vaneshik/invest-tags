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

function checkQuotation(x) {
  if (x == null || !/^-?\d+$/.test(x.units) || !Number.isInteger(x.nano ?? 0)) throw new Error('Quotation');
}
function number(x) {
  checkQuotation(x);
  return Number(x.units) + (x.nano ?? 0) / 1e9;
}
function nanos(x) {
  checkQuotation(x);
  return BigInt(x.units) * 1_000_000_000n + BigInt(x.nano ?? 0);
}
function rub(x, read = number) {
  if (x?.currency?.toLowerCase() !== 'rub') throw new Error('Currency');
  return read(x);
}

// Reverse executed trades in units, not lots. Payment already includes bond
// accrued interest. Commissions, tax and income have their own signed payments.
function holdings(portfolios, ledger, at) {
  // Keep the broker's exact units until all cash movements cancel. Otherwise
  // a -0.01 balance can drift below the one-kopeck reconciliation limit.
  let cashNanos = 0n;
  const assets = new Map();
  // A position can trade under several instrument IDs (different trading modes).
  // Net units by position, but use an actual instrument ID to request quotes.
  function add(accountId, uid, type, quantity, positionUid, zeroMark = false) {
    const currency = type === 'currency';
    if (
      !uid ||
      (!currency && !['share', 'etf', 'bond'].includes(type)) ||
      !(currency ? Number.isFinite(quantity) : Number.isSafeInteger(quantity))
    )
      throw new Error('Unsupported asset');
    const key = JSON.stringify([accountId, positionUid || null, positionUid ? null : uid]);
    const entry = assets.get(key) ?? {
      accountId,
      uid,
      positionUid,
      type,
      quantity: 0,
      alternatives: new Set(),
    };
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
        cashNanos += nanos(pos.quantity);
      } else {
        add(
          p.accountId,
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
  for (const { accountId, time, kind, payment, uid, positionUid, type, quantity } of ledger) {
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
      add(accountId, uid, type, units, positionUid);
    } else if (!cashOnly.has(kind)) throw new Error('Unsupported movement');
    cashNanos -= rub(payment, nanos);
  }
  const positions = [...assets.values()].filter(p => p.quantity !== 0);
  return { cash: Number(cashNanos) / 1e9, positions };
}

// A trade and the current holding can refer to different listings of the
// same share. Only look up identity when reversing trades creates a deficit.
async function shareIdentity(call, position) {
  const { instrument } = await call('GetInstrumentBy', {
    idType: 'INSTRUMENT_ID_TYPE_UID',
    id: position.uid,
  });
  if (
    !instrument ||
    instrument.uid !== position.uid ||
    (position.positionUid && instrument.positionUid !== position.positionUid) ||
    instrument.instrumentType !== 'share' ||
    instrument.currency?.toLowerCase() !== 'rub' ||
    !instrument.assetUid ||
    !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(instrument.isin ?? '')
  )
    return null;
  return instrument.assetUid + ':' + instrument.isin;
}

const listingKey = p => JSON.stringify([p.accountId, p.uid]);

async function reconcileShares(call, positions, aliases) {
  for (const deficit of positions) {
    if (deficit.quantity >= 0) continue;
    if (deficit.type !== 'share') return false;
    const candidates = positions.filter(
      p => p.accountId === deficit.accountId && p.type === 'share' && p.quantity >= -deficit.quantity
    );
    if (!candidates.length) return false;
    const key = await shareIdentity(call, deficit);
    if (!key) return false;
    let match;
    for (const candidate of candidates) {
      if ((await shareIdentity(call, candidate)) !== key) continue;
      if (match) return false;
      match = candidate;
    }
    if (!match) return false;
    match.quantity += deficit.quantity;
    match.zeroMark = false;
    // On later dates the purchase no longer needs reversing, but the
    // holding may still have no candles under its current instrument ID.
    const listing = listingKey(match);
    if (!aliases.has(listing)) aliases.set(listing, new Set());
    aliases.get(listing).add(deficit.uid);
    deficit.quantity = 0;
  }
  return true;
}

class EmptyHistory extends Error {}

function priceFailure(stage, error) {
  if (error instanceof AccessError) throw error;
  const failure = new Error(stage);
  failure.stage = stage;
  if (Number.isInteger(error?.status)) failure.status = error.status;
  return failure;
}

async function fetchRows(call, method, params, stage) {
  try {
    return await call(method, params);
  } catch (error) {
    throw priceFailure(stage, error);
  }
}

async function closingPrice(call, { uid, type }, at, marks) {
  const date = new Date(at + 3 * 3600000).toISOString().slice(0, 10);
  const midnight = Date.parse(date + 'T00:00:00Z');
  // The Moscow date rolls over three hours before its UTC candle timestamp.
  const cutoff = Math.min(at, midnight);
  // Never reuse a close across the Moscow/UTC boundary. For bonds the
  // coupon and principal must also belong to the exact valuation date.
  const key = JSON.stringify([uid, type, midnight, cutoff]);
  const saved = marks?.get(key);
  if (saved) return saved;
  const remember = (...mark) => {
    marks?.put(key, mark);
    return mark;
  };
  const earliest = midnight - (type === 'currency' ? 31 : 10) * DAY;
  const range = {
    instrumentId: uid,
    from: new Date(earliest).toISOString(),
    to: new Date(midnight + DAY - 1).toISOString(),
  };
  const { candles } = await fetchRows(
    call,
    'GetCandles',
    { ...range, interval: 'CANDLE_INTERVAL_DAY' },
    'close'
  );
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
    if (Date.parse(rates[0].time) >= midnight - 10 * DAY) return remember(number(rates[0].close));
    // Thinly traded pairs: smooth stale prices using only preceding sessions.
    const recent = rates.slice(0, 5);
    return remember(recent.reduce((sum, c) => sum + number(c.close), 0) / recent.length);
  }
  const price = number(completed[0]?.close);
  if (!(price > 0)) throw new Error('Price');
  if (type !== 'bond') return remember(price);
  const response = await fetchRows(call, 'GetAccruedInterests', range, 'interest');
  const rows = response?.accruedInterests;
  const interest =
    Array.isArray(rows) && rows.find(x => typeof x?.date === 'string' && x.date.slice(0, 10) === date);
  if (!interest) throw priceFailure('interest');
  let nominal;
  try {
    nominal = number(interest.nominal);
    if (!(nominal > 0 && Number.isFinite(nominal))) throw new Error();
  } catch {
    throw priceFailure('nominal');
  }
  try {
    return remember(price, nominal, number(interest.value));
  } catch {
    throw priceFailure('interest');
  }
}

async function positionPrice(call, position, at, marks) {
  let keepZero = position.zeroMark && ['share', 'etf'].includes(position.type);
  let failure;
  for (const uid of [position.uid, ...position.alternatives]) {
    try {
      const [price, nominal, accrued] = await closingPrice(call, { uid, type: position.type }, at, marks);
      return position.type === 'bond' ? (price * nominal) / 100 + accrued : price;
    } catch (error) {
      if (error instanceof AccessError) throw error;
      failure ??= error;
      if (!(error instanceof EmptyHistory)) keepZero = false;
    }
  }
  // Keep the broker's zero mark only for unchanged units and empty price history.
  if (keepZero) return 0;
  throw failure;
}

export async function reconstruct(
  call,
  portfolios,
  ledger,
  at,
  report = () => {},
  aliases = new Map(),
  marks
) {
  const fail = (code, detail) => {
    report(code, detail);
    return null;
  };
  let state;
  try {
    state = holdings(portfolios, ledger, at);
  } catch (error) {
    if (error.message === 'Currency' || error.message === 'FX') return fail('currency');
    if (error.message === 'Unsupported movement') return fail('movement');
    if (error.message === 'Unreconciled NAV') return fail('balance');
    return fail('positions');
  }
  try {
    if (!(await reconcileShares(call, state.positions, aliases))) return fail('quantity');
  } catch (error) {
    if (error instanceof AccessError) throw error;
    return fail('quantity');
  }
  const positions = state.positions.filter(p => p.quantity !== 0);
  for (const p of positions) {
    if (p.type === 'share') {
      for (const uid of aliases.get(listingKey(p)) ?? []) p.alternatives.add(uid);
    }
  }
  let total = state.cash;
  for (let i = 0; i < positions.length; i += 4) {
    const chunk = positions.slice(i, i + 4);
    // A missing quote must not hide a concurrent authorization failure.
    const prices = await Promise.allSettled(chunk.map(p => positionPrice(call, p, at, marks)));
    const denied = prices.find(p => p.status === 'rejected' && p.reason instanceof AccessError);
    if (denied) throw denied.reason;
    for (const [j, price] of prices.entries()) {
      if (price.status === 'rejected') {
        const { type, uid } = chunk[j];
        const code = type === 'currency' ? 'currency' : type === 'bond' ? 'bond' : 'quote';
        return fail(code, { uid, at, stage: price.reason?.stage ?? 'close', status: price.reason?.status });
      }
      total += chunk[j].quantity * price.value;
    }
  }
  if (!Number.isFinite(total) || total < -0.01) return fail('balance');
  return Math.max(total, 0);
}
