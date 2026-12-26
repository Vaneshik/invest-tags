import { dailyReturns } from './daily.mjs';

export const accountBadges = {
  green: ['💎', 'Двойной плюс', 'TWR за 30 и 365 дней выше нуля'],
  moon: ['🚀', 'На Луну', 'TWR за 30 дней от +10%'],
  coupon: ['🎟️', 'Купонщик', 'За 30 дней пришли купоны'],
  stipend: ['💰', 'Два источника', 'За 30 дней пришли купоны и дивиденды'],
  rent: ['💰', 'Рантье', 'За 365 дней было хотя бы 10 дивидендных зачислений'],
  diploma: ['📉', 'Красный квартал', 'Три последних закрытых месяца подряд в минусе'],
  return: ['🔥', 'Воскрешение', 'После просадки от 20% портфель вернулся к прежнему пику TWR'],
};

// Only genuinely observed consecutive days qualify for path-dependent awards.
export function historyAwards(points, flows) {
  const offset = 10800000;
  const stamp = t => Math.floor((t + offset) / 86400000);
  const completed = points.slice(0, -1);
  const last = points.at(-1);
  if (!last || !completed.length) return [];
  let index = 1,
    peak = 1,
    dip = false,
    back = false;
  const monthly = new Map();
  for (let i = 1; i < completed.length; i++) {
    const a = completed[i - 1],
      b = completed[i];
    const month = new Date(b.time + offset).toISOString().slice(0, 7);
    const delta = stamp(b.time) - stamp(a.time);
    const step = delta === 1 && a.value > 0 && b.value > 0 ? dailyReturns([a, b], flows).twr : null;
    if (!Number.isFinite(step) || step <= -100) {
      index = peak = 1;
      dip = false;
      monthly.set(month, NaN);
      continue;
    }
    const factor = 1 + step / 100;
    index *= factor;
    if (index <= peak * 0.8) dip = true;
    if (index >= peak * (1 - 1e-12)) {
      if (dip) back = true;
      peak = Math.max(peak, index);
      dip = false;
    }
    monthly.set(month, (monthly.get(month) ?? 1) * factor);
  }
  const closing = new Date(last.time + offset);
  const boundary = new Date(Date.UTC(closing.getUTCFullYear(), closing.getUTCMonth() - 3, 1));
  const firstDay = boundary.getTime() / 86400000;
  const endDay = Date.UTC(closing.getUTCFullYear(), closing.getUTCMonth(), 1) / 86400000;
  const days = completed.filter(p => stamp(p.time) >= firstDay - 1 && stamp(p.time) < endDay);
  let red = days.length === endDay - firstDay + 1 && days.every((p, i) => stamp(p.time) === firstDay - 1 + i);
  for (let i = 0; i < 3; i++) {
    if (!(monthly.get(boundary.toISOString().slice(0, 7)) < 1 - 1e-12)) red = false;
    boundary.setUTCMonth(boundary.getUTCMonth() + 1);
  }
  return [...(back ? ['return'] : []), ...(red ? ['diploma'] : [])];
}

export function accountAwards(data, periods, stats) {
  const earned = [];
  const ok = i => data.fullPeriod?.[i] && Number.isFinite(data.twr?.[i]) && !data.dailyFrom?.[i];
  if (ok(0) && ok(1) && data.twr.every(v => v > 0)) earned.push('green');
  if (ok(0) && data.twr[0] >= 10) earned.push('moon');
  const month = periods?.find(p => p.days === 30)?.totals;
  const paid = k => Object.values(month?.[k] ?? {}).some(v => v > 0n);
  if (paid('COUPON')) earned.push('coupon');
  if (paid('COUPON') && paid('DIVIDEND')) earned.push('stipend');
  if (stats?.dividends >= 10) earned.push('rent');
  return earned.concat(data.historyAwards ?? []);
}
