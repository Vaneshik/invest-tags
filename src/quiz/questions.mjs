import { marketRound, marketResult } from './market.mjs';
const H = 3600000,
  DAY = 24 * H;
const cbr = 'https://www.cbr.ru/';
const daily = cbr + 'scripts/XML_daily.asp';
const calendar = cbr + 'dkp/cal_mp/';
const decisions = cbr + 'dkp/mp_dec/';
const date = t => new Date(t).toISOString().slice(0, 10).split('-').reverse().join('.');
const midnight = t => Math.floor((t + 3 * H) / DAY) * DAY;
const urlFor = d => daily + '?date_req=' + d.replaceAll('.', '/');
const fixed = (n, places) => (n / 10 ** places).toFixed(places).replace('.', ',');
const months = 'января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ');

export async function fetchSource(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: 'error' });
  if (!response.ok) throw new Error('Public source unavailable');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 1500000) throw new Error('Unexpected public response');
  return new TextDecoder(url.startsWith(daily) ? 'windows-1251' : 'utf8').decode(bytes);
}

export function quote(xml, code) {
  const when = xml.match(/<ValCurs\s+Date="(\d\d\.\d\d\.\d{4})"/)?.[1];
  const entry = xml
    .match(/<Valute\b[^>]*>[\s\S]*?<\/Valute>/g)
    ?.find(r => r.includes('<CharCode>' + code + '</CharCode>'));
  const v = entry?.match(/<Value>(\d{1,5}),(\d{4})<\/Value>/);
  if (!when || !v || !entry.includes('<Nominal>1</Nominal>')) return;
  const value = Number(v[1] + v[2]);
  if (value > 0) return { date: when, value };
}

function decision(text) {
  const m = text
    .replaceAll(/&(?:nbsp|#160);/g, ' ')
    .match(
      /href="(\/press\/pr\/?\?file=(\d\d)(\d\d)(\d{4})_\d{6}key\.htm)">Банк России[^<]{0,180}?ставку[^<]{0,130}?(\d{1,2}),(\d\d)% годовых/i
    );
  if (m)
    return {
      source: new URL(m[1], cbr).href,
      date: m[2] + '.' + m[3] + '.' + m[4],
      value: Number(m[5] + m[6]),
    };
}
function meeting(text, day) {
  const cleaned = text
    .replaceAll(/<[^>]*>/g, ' ')
    .replaceAll(/&(?:nbsp|#160);/g, ' ')
    .replaceAll(/\s+/g, ' ');
  const d = new Date(day);
  return cleaned.includes(
    d.getUTCDate() +
      ' ' +
      months[d.getUTCMonth()] +
      ' ' +
      d.getUTCFullYear() +
      ' года Заседание Совета директоров Банка России по ключевой ставке'
  );
}

export async function forecast(now, used, read = fetchSource, rateOnly = false) {
  const today = midnight(now);
  const localHour = (now + 3 * H - today) / H;
  if ((localHour < 11.5 || localHour >= 17) && [4, 5].includes(new Date(today).getUTCDay())) {
    const target = localHour >= 17 ? today + DAY : today;
    const key = 'rate-' + date(target);
    try {
      if (!used.includes(key) && meeting(await read(calendar), target)) {
        const last = decision(await read(decisions));
        if (last && last.date !== date(target)) {
          return {
            key,
            kind: 'rate',
            target: date(target),
            base: last.value,
            question:
              'Что ЦБ сделает с ключевой ставкой ' + date(target) + '? Сейчас ' + fixed(last.value, 2) + '%.',
            options: ['Снизит', 'Оставит', 'Поднимет'],
            close: target + 9 * H,
            check: target + 10.5 * H,
            expires: target + 18 * H,
          };
        }
      }
    } catch {
      /* Other events can still be available. */
    }
  }
  if (rateOnly) return;
  const baseDay = localHour >= 17 ? today + DAY : today;
  const target = date(baseDay + DAY),
    key = 'fx-' + target;
  if (used.includes(key) || now > baseDay + 7 * H || ![1, 2, 3, 4, 5].includes(new Date(baseDay).getUTCDay()))
    return;
  const code = (baseDay / DAY) % 2 ? 'CNY' : 'USD';
  const base = quote(await read(daily), code);
  if (base?.date !== date(baseDay)) return;
  const value = base.value;
  const lo = Math.ceil((value * 399) / 400),
    hi = Math.floor((value * 401) / 400);
  const currency = code === 'CNY' ? 'юаня' : 'доллара';
  return {
    key,
    kind: 'fx',
    code,
    target,
    base: value,
    question:
      'Где окажется курс ' +
      currency +
      ' ЦБ на ' +
      target +
      '? Коридор ' +
      fixed(lo, 4) +
      '–' +
      fixed(hi, 4) +
      ' ₽.',
    note: 'База ' + fixed(value, 4) + ' ₽ на ' + base.date + '. Границы входят в коридор ±0,25%.',
    options: ['Ниже', 'Внутри', 'Выше'],
    close: baseDay + 7.5 * H,
    check: baseDay + 8 * H,
    expires: baseDay + 18 * H,
  };
}

// The public event fixes the answer. No model is called when settling.
export async function resolveQuestion(q, now, read) {
  if (now < q.close) return;
  if (q.kind === 'news') return { win: q.win, proof: q.proof, source: q.source };
  if (now >= q.expires) return { void: true };
  if (now < q.check) return;
  if (q.kind === 'market') return marketResult(q, now, read);
  read ??= fetchSource;
  if (q.kind === 'rate') {
    const actual = decision(await read(decisions));
    if (actual?.date !== q.target) return;
    return {
      win: 1 + Math.sign(actual.value - q.base),
      proof: 'Ставка ЦБ — ' + fixed(actual.value, 2) + '%.',
      source: actual.source,
    };
  }
  const source = urlFor(q.target);
  const actual = quote(await read(source), q.code);
  if (actual?.date !== q.target) return;
  const change = (actual.value - q.base) * 400;
  return {
    win: change < -q.base ? 0 : change > q.base ? 2 : 1,
    proof: 'Курс ЦБ на ' + q.target + ' — ' + fixed(actual.value, 4) + ' ₽ за 1 ' + q.code + '.',
    source,
  };
}

export function questions({ read, now = Date.now, pick } = {}) {
  return async used => {
    const t = now();
    const rate = await forecast(t, used, read, true);
    if (rate && rate.close - now() > 60000) return rate;
    const round = await marketRound(now(), used, read, pick);
    if (round) return round;
    // Keep an official future FX fixing as a fallback if both venues are unavailable.
    const fx = await forecast(now(), used, read);
    if (fx && fx.close - now() > 60000) return fx;
  };
}
