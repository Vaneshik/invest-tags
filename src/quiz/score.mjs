export const shortName = user =>
  (user.first_name || user.username || 'Игрок')
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, 30) || 'Игрок';
export const badges = {
  first: ['🦆', 'Допуск к лабе', 'Первый верный прогноз'],
  streak: ['🎓', 'Автомат', 'Три попадания подряд'],
  solo: ['💻', 'На моей машине работает', 'Единственный верный прогноз из пяти и более'],
  back: ['🔥', 'Камбэк', 'Попадание после двух промахов'],
  oracle: ['🔮', 'Оракул', 'Два верных решения по ставке'],
  rare: ['🖤', 'Чёрный лебедь', 'Вариант угадали не больше 20% из десяти и более игроков'],
  race: ['🏁', 'Форсаж на Кронве', 'Три победы в биржевых гонках'],
  master: ['🏆', 'Защита диплома', '25 попаданий в прогнозах'],
  leader: ['👑', 'Батя потока', 'Первое место за всё время после пяти прогнозов'],
};
const day = t => Math.floor((t + 10800000) / 86400000);
const empty = () => ({ n: 0, hits: 0, points: 0 });
function add(s, hit, points) {
  s.n++;
  s.hits += Number(hit);
  s.points += points;
}
function player(name) {
  return { name, all: empty(), news: empty(), days: {}, badges: [], run: 0, rates: 0 };
}

export function standings(players, period, now) {
  const cutoff = day(now) - 29;
  const list = [];
  for (const [id, p] of Object.entries(players)) {
    if (p.hidden) continue;
    const value =
      period === 'month'
        ? empty()
        : period === 'news'
          ? p.news
          : period === 'race'
            ? (p.race ?? empty())
            : p.all;
    if (period === 'month')
      for (const [d, stats] of Object.entries(p.days)) {
        if (Number(d) < cutoff) continue;
        for (const field of Object.keys(value)) value[field] += stats[field];
      }
    if (value.n) list.push({ id, name: p.name, ...value });
  }
  const eligible = row => period === 'news' || period === 'race' || row.n >= 5;
  list.sort(
    (a, b) =>
      Number(eligible(b)) - Number(eligible(a)) || b.points - a.points || a.name.localeCompare(b.name, 'ru')
  );
  for (const [i, row] of list.entries()) {
    if (!eligible(row)) row.rank = null;
    else row.rank = list[i - 1]?.points === row.points ? list[i - 1].rank : i + 1;
  }
  return list;
}

export function recordVote(q, answer, seq, eligible) {
  if (!q || q.poll !== answer.poll_id) return false;
  const u = answer.user,
    c = answer.voter_chat;
  if (!!u === !!c || !Number.isSafeInteger((u ?? c).id)) return false;
  const id = u ? String(u.id) : 'c' + c.id;
  const previous = q.votes[id];
  if (previous?.seq >= seq) return false;
  const ids = answer.option_ids;
  if (!Array.isArray(ids) || ids.length > 1) return false;
  const choice = ids[0] ?? null;
  if (choice !== null && (!Number.isInteger(choice) || !q.options[choice])) return false;
  const stable = answer.option_persistent_ids?.[0];
  if (stable && q.ids?.[choice] && stable !== q.ids[choice]) return false;
  const canScore = !!u && !u.is_bot && eligible && choice !== null && !previous?.left;
  q.votes[id] = {
    seq,
    choice,
    ...(previous?.left ? { left: true } : {}),
    ...(canScore ? { name: shortName(u) } : {}),
  };
  return true;
}

export function closePoll(q, poll) {
  if (!q || poll.id !== q.poll || !poll.is_closed || poll.options?.length !== q.options.length) return false;
  const counts = q.options.map(
    (_, i) =>
      (q.ids?.[i] ? poll.options.find(x => x.persistent_id === q.ids[i]) : poll.options[i])?.voter_count
  );
  if (
    !counts.every(n => Number.isSafeInteger(n) && n >= 0) ||
    counts.reduce((s, n) => s + n, 0) !== poll.total_voter_count
  )
    return false;
  q.counts = counts;
  return true;
}
export function complete(q) {
  if (!q.counts) return false;
  const totals = q.options.map(() => 0);
  for (const v of Object.values(q.votes)) if (v.choice !== null) totals[v.choice]++;
  return totals.every((x, i) => x === q.counts[i]);
}

export function award(players, q, win) {
  const entries = Object.entries(q.votes).filter(([, v]) => v.name && v.choice !== null);
  const hits = entries.filter(([, v]) => v.choice === win).length;
  const n = entries.length;
  const highlights = [];
  const winners = [];
  for (const [id, vote] of entries) {
    const p = (players[id] ??= player(vote.name));
    p.name = vote.name;
    const hit = vote.choice === win;
    const earn = k => {
      if (!p.badges.includes(k)) {
        p.badges.push(k);
        if (!p.hidden) highlights.push({ name: p.name, k });
      }
    };
    if (q.kind === 'news') {
      add(p.news, hit, Number(hit));
      if (p.news.hits >= 3 && !p.badges.includes('news')) p.badges.push('news');
      continue;
    }
    const score = hit ? q.options.length - 1 : -1;
    const today = day(q.close);
    add(p.all, hit, score);
    if (q.mode === 'race') {
      add((p.race ??= empty()), hit, score);
      if (p.race.hits >= 3) earn('race');
    }
    add((p.days[today] ??= empty()), hit, score);
    for (const d in p.days) if (Number(d) < today - 29) delete p.days[d];
    if (!hit) {
      p.run = Math.min(0, p.run) - 1;
      continue;
    }
    earn('first');
    if (p.run <= -2) earn('back');
    p.run = Math.max(0, p.run) + 1;
    if (!p.hidden && q.kind === 'market') winners.push({ name: p.name, run: p.run });
    if (p.run >= 3) earn('streak');
    if (q.kind === 'rate' && ++p.rates >= 2) earn('oracle');
    if (n >= 10 && hits * 5 <= n) earn('rare');
    if (n >= 5 && hits === 1) earn('solo');
    if (p.all.hits >= 25) earn('master');
  }
  const highlight = highlights.find(h => h.k === 'solo') ?? highlights.find(h => h.k !== 'first');
  return { hits, n, highlight, winners: winners.sort((a, b) => b.run - a.run).slice(0, 5) };
}
