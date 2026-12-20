// Reversing a year of payments can leave sub-kopeck residuals in an
// empty account. Never compound a return on less than one kopeck.
const money = value => (Math.abs(value) < 0.01 ? 0 : value);

// Cash flows are applied at the start (deposits) or end (withdrawals)
// of the day. A gap without flows can be linked for TWR, but not summed.
export function dailyReturns(points, flows) {
  const unavailable = { twr: null, sum: null };
  if (!points[0] || !points.at(-1)) return unavailable;
  let previous = points[0];
  let product = 1;
  let sum = 0;
  let invested = false;
  let firstValue;
  let gap = false;
  for (const point of points.slice(1)) {
    if (!point) {
      gap = true;
      sum = null;
      continue;
    }
    let deposits = 0;
    let withdrawals = 0;
    for (const { time, amount } of flows) {
      if (time <= previous.time || time > point.time) continue;
      if (!Number.isFinite(amount) || (gap && amount !== 0)) return unavailable;
      if (amount > 0) deposits += amount;
      else withdrawals -= amount;
    }
    const base = money(previous.value + deposits);
    const final = money(point.value + withdrawals);
    if (!Number.isFinite(base) || !Number.isFinite(final) || base < 0 || final < 0) return unavailable;
    if (base > 0) {
      const factor = final / base;
      product *= factor;
      if (sum !== null) sum += factor - 1;
      invested = true;
    } else if (final !== 0) {
      // No denominator before the first positive valuation. Never skip
      // an unexplained gain after investing or a withdrawal from zero.
      if (invested || withdrawals || gap) return unavailable;
      firstValue = point.time;
    }
    previous = point;
    gap = false;
  }
  const pct = x => (!Number.isFinite(x * 100) ? null : Math.abs(x) < 1e-12 ? 0 : x * 100);
  return invested
    ? { twr: pct(product - 1), sum: sum === null ? null : pct(sum), ...(firstValue ? { firstValue } : {}) }
    : unavailable;
}

// Two overlapping ranges cover a year plus the lookback for a prior close.
// Only cache public market data for the duration of this calculation.
export function priceHistory(call, midnight) {
  const day = 86400000;
  const cache = new Map();
  return (method, body) => {
    if (method === 'GetInstrumentBy') {
      const key = 'instrument:' + body.id;
      if (!cache.has(key)) cache.set(key, call(method, body));
      return cache.get(key);
    }
    const early = Date.parse(body.to) <= midnight - 320 * day;
    const key = [method, body.instrumentId, early].join(':');
    if (!cache.has(key)) {
      const from = midnight - (early ? 397 : 352) * day;
      const to = early ? midnight - 320 * day : midnight + day - 1;
      cache.set(
        key,
        call(method, {
          ...body,
          from: new Date(from).toISOString(),
          to: new Date(to).toISOString(),
        })
      );
    }
    return cache.get(key);
  };
}
