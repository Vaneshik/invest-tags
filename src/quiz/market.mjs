import { randomInt } from 'node:crypto';
import { moexCandles } from '../transport.mjs';

const MIN = 60000;
const moscow = t => new Date(t + 180 * MIN).toISOString().slice(0, 19).replace('T', ' ');
const clock = t => moscow(t).slice(11, 16);
const names = {
  SBER: 'Сбер',
  GAZP: 'Газпром',
  LKOH: 'Лукойл',
  YDEX: 'Яндекс',
  VTBR: 'ВТБ',
  T: 'Т-Технологии',
  BTC: 'BTC',
  ETH: 'ETH',
  SOL: 'SOL',
  BNB: 'BNB',
  DOGE: 'DOGE',
  XRP: 'XRP',
};
const pools = {
  moex: ['SBER', 'GAZP', 'LKOH', 'YDEX', 'VTBR', 'T'],
  spot: ['BTC', 'ETH', 'SOL', 'BNB', 'DOGE', 'XRP'],
};
const venue = { moex: 'Мосбиржа', spot: 'Binance · USDT' };
const formats = ['move', 'race', 'touch'];
const pct = bps => (bps / 100).toFixed(2).replace('.', ',') + '%';

function source(market, symbol, start, end) {
  if (!pools[market].includes(symbol)) throw new Error('Unsupported market');
  if (market === 'moex')
    return (
      'https://iss.moex.com/iss/engines/stock/markets/shares/boards/TQBR/securities/' +
      symbol +
      '/candles.json?interval=1&iss.meta=off&from=' +
      encodeURIComponent(moscow(start)) +
      '&till=' +
      encodeURIComponent(moscow(end - 1000))
    );
  return (
    'https://data-api.binance.vision/api/v3/klines?interval=1m&symbol=' +
    symbol +
    'USDT&startTime=' +
    start +
    '&endTime=' +
    (end - 1) +
    '&limit=100'
  );
}

async function download(url) {
  if (url.startsWith('https://iss.moex.com/')) return moexCandles(url);
  const r = await fetch(url, { signal: AbortSignal.timeout(4500), redirect: 'error' });
  if (!r.ok) throw new Error('No candles');
  return r.json();
}

function price(value) {
  if (!/^\d{1,9}(\.\d{1,8})?$/.test(String(value))) return;
  const [whole, fraction = ''] = String(value).split('.');
  return BigInt(whole + fraction.padEnd(8, '0'));
}

// Only complete, traded minutes from the specified window, independent of fetch time.
export function candles(data, market, start, end) {
  const out = new Map();
  const stock = market === 'moex';
  const columns = data?.candles?.columns;
  for (const row of stock ? data.candles.data : data) {
    const field = name => row[columns.indexOf(name)];
    const time = stock ? Date.parse(field('begin').replace(' ', 'T') + '+03:00') : row[0];
    if (!Number.isSafeInteger(time) || time % MIN || time < start || time >= end) continue;
    if (out.has(time)) throw new Error('Duplicate minute');
    if (stock ? field('end') !== moscow(time + MIN - 1000) : row[6] !== time + MIN - 1) continue;
    const open = price(stock ? field('open') : row[1]);
    const close = price(stock ? field('close') : row[4]);
    const volume = Number(stock ? field('volume') : row[5]);
    if (!open || !close || !Number.isFinite(volume) || volume <= 0) continue;
    const high = price(stock ? field('high') : row[2]);
    const low = price(stock ? field('low') : row[3]);
    // Missing extremes must not change settlement or create invented wicks.
    const valid = low && high && low <= open && low <= close && high >= open && high >= close;
    out.set(time, valid ? { open, high, low, close, volume } : { open, close });
  }
  return out;
}

async function series(market, symbols, start, end, read) {
  return Promise.all(
    symbols.map(async ticker => {
      const url = source(market, ticker, start, end);
      return { url, ticker, rows: candles(await read(url), market, start, end) };
    })
  );
}

function history(tapes, market, result = false, bps) {
  const common = [...tapes[0].rows.keys()].filter(t => tapes.every(s => s.rows.has(t)));
  if (common.length < 2) return;
  const start = Math.min(...common),
    end = Math.max(...common) + MIN;
  const lines = tapes.map(({ ticker, rows }) => {
    const base = rows.get(start).open;
    const pct = value => (Number(value - base) / Number(base)) * 100;
    const points = [0];
    const bars = [];
    for (let t = start; t < end; t += MIN) {
      const bar = rows.get(t);
      points.push(bar ? pct(bar.close) : null);
      if (tapes.length === 1)
        bars.push(
          bar?.high
            ? {
                open: pct(bar.open),
                high: pct(bar.high),
                low: pct(bar.low),
                close: pct(bar.close),
                volume: bar.volume,
              }
            : null
        );
    }
    const line = { ticker, points, price: Number(rows.get(end - MIN).close) / 1e8 };
    if (bars.length && bars.every((bar, i) => bar || points[i + 1] === null)) {
      line.bars = bars;
      line.currency = market === 'moex' ? 'RUB' : 'USDT';
    }
    return line;
  });
  return { lines, start, end, result, limit: bps ? bps / 100 : 0 };
}

export async function marketRound(now, used, read = download, pick = randomInt) {
  const close = Math.ceil(now / MIN) * MIN + 5 * MIN;
  const start = close + MIN,
    end = start + 30 * MIN;
  const from = clock(start),
    to = clock(end);
  const session = (from >= '10:00' && to <= '18:35') || (from >= '19:10' && to <= '23:40');
  const previous = used.find(k => k.startsWith('market-'))?.split('-');
  const mode = formats[(formats.indexOf(previous?.[1]) + 1) % formats.length];
  const markets =
    session && from < to && moscow(start).slice(0, 10) === moscow(end).slice(0, 10)
      ? ['moex', 'spot']
      : ['spot'];
  for (const market of markets) {
    const stock = market === 'moex';
    const pool = pools[market].filter(x => x !== previous?.[2]);
    const symbols = Array.from(
      { length: mode === 'race' ? 3 : 1 },
      () => pool.splice(pick(pool.length), 1)[0]
    );
    const key = ['market', mode, ...symbols, start].join('-');
    if (used.includes(key)) continue;
    const last = Math.floor(now / MIN) * MIN;
    let chart;
    try {
      const tapes = await series(market, symbols, last - 45 * MIN, last, read);
      const freshness = last - (stock ? 22 : 3) * MIN;
      if (tapes.some(({ rows }) => rows.size < 5 || Math.max(...rows.keys()) < freshness)) continue;
      chart = history(tapes, market);
      if (!chart || chart.end < freshness || chart.end - chart.start < 5 * MIN) continue;
    } catch {
      continue;
    }
    const asset = names[symbols[0]];
    const bps = mode === 'touch' ? (stock ? 20 : 35) : stock ? 10 : 15;
    const limit = pct(bps);
    const base = {
      key,
      kind: 'market',
      market,
      mode,
      symbols,
      start,
      end,
      close,
      chart,
      check: end + (stock ? 16 * MIN : 10000),
      expires: end + (stock ? 40 : 15) * MIN,
      note: venue[market] + ' · ' + from + '–' + to + ' МСК',
    };
    if (mode === 'race')
      return {
        ...base,
        question: 'Кто выиграет гонку за 30 минут?',
        options: symbols.map(x => names[x]),
        note: base.note + ' · по изменению в %',
      };
    if (mode === 'touch')
      return {
        ...base,
        bps,
        question: asset + ' · Какой уровень возьмём первым?',
        options: ['−' + limit, 'Ни один', '+' + limit],
        note: base.note + ' · по закрытию свечи 1 мин',
      };
    return {
      ...base,
      bps,
      question: asset + ' через 30 минут?',
      options: ['Вниз', 'Боковик ±' + limit, 'Вверх'],
    };
  }
}

function change(open, close) {
  const delta = (Number(close - open) / Number(open)) * 100;
  return (delta > 0 ? '+' : '') + delta.toFixed(4).replace('.', ',') + '%';
}

export async function marketResult(q, now, read = download) {
  if (now < q.check || now < q.end) return;
  if (now >= q.expires) return { void: true };
  const tapes = await series(q.market, q.symbols, q.start, q.end, read);
  const returns = [];
  for (const { rows, ticker } of tapes) {
    const open = rows.get(q.start)?.open,
      close = rows.get(q.end - MIN)?.close;
    if (!open || !close) return;
    returns.push({ ticker, open, close });
  }
  const sources = tapes.map(t => ({ text: t.ticker, url: t.url }));
  const chart = history(tapes, q.market, true, q.bps);
  const proof = returns.map(r => names[r.ticker] + ' ' + change(r.open, r.close)).join('  ·  ');
  if (q.mode === 'race') {
    // Compare exact ratios before rounding anything for Telegram.
    const best = returns.findIndex(a => returns.every(b => a === b || a.close * b.open > b.close * a.open));
    if (best < 0) return { void: true, proof: 'Ничья на первом месте. ' + proof, sources };
    return { win: best, proof, sources, chart };
  }
  const { open, close } = returns[0];
  const threshold = open * BigInt(q.bps);
  const diff = value => (value - open) * 10000n;
  if (q.mode === 'move')
    return {
      win: diff(close) < -threshold ? 0 : diff(close) > threshold ? 2 : 1,
      chart,
      proof,
      sources,
    };
  for (let t = q.start; t < q.end; t += MIN) {
    const bar = tapes[0].rows.get(t);
    if (!bar) return;
    const step = diff(bar.close);
    if (step <= -threshold || step >= threshold)
      return {
        win: step < 0n ? 0 : 2,
        chart: { ...chart, hit: (t - q.start) / MIN + 1 },
        proof: names[q.symbols[0]] + ' к ' + clock(t + MIN) + ' МСК · ' + change(open, bar.close),
        sources,
      };
  }
  return {
    win: 1,
    chart,
    proof: 'Финиш · ' + proof,
    sources,
  };
}
