import { badges, standings } from './score.mjs';
import { accountBadges } from '../portfolio/badges.mjs';

export const button = (text, action, icon) => ({
  text,
  callback_data: 'g:' + action,
  ...(icon ? { icon } : {}),
});
const forecasts = button('Прогнозы', 'card', '🔮');
const investments = button('Портфель', 'money', '💎');
export const tabs = [[forecasts, investments]];
const back = [button('← Прогнозы', 'card')];
const clock = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const time = t => clock.format(t) + ' МСК';
const signed = n => (n > 0 ? '+' + n : String(n));
const labels = { all: 'За всё время', month: '30 дней', race: 'Гонки' };
const crown = (rank, n) => rank === 1 && n >= 5;
const count = (earned, catalog) => earned.length + '/' + Object.keys(catalog).length;
const firstRound = 'Первый прогноз — /quiz в группе. Место появится после итога.';

export function top(players, period, now, page = 0) {
  const list = standings(players, period, now);
  const pages = Math.max(1, Math.ceil(list.length / 10));
  page = Math.max(0, Math.min(page, pages - 1));
  const news = period === 'news';
  const lines = [
    news
      ? 'Архив квизов'
      : period === 'race'
        ? 'Топ гонок · за всё время'
        : 'Топ прогнозов · ' + labels[period].toLowerCase(),
  ];
  const icons = ['🏆'];
  if (list.length) lines.push(news ? 'Игрок · попадания' : 'Игрок · очки · попадания', '');
  for (const row of list.slice(page * 10, page * 10 + 10)) {
    if (period === 'all' && crown(row.rank, row.n)) icons[lines.length] = '👑';
    const points = news ? '' : signed(row.points) + ' · ';
    lines.push(row.rank + '. ' + row.name + ' · ' + points + row.hits + '/' + row.n);
  }
  if (!list.length) lines.push('', period === 'race' ? 'Пока нет завершённых гонок.' : firstRound);
  const rows = [
    Object.entries(labels)
      .filter(([k]) => k !== period)
      .map(([k, v]) => button(v, 'top:' + k + ':0')),
  ];
  if (pages > 1)
    rows.push([
      ...(page ? [button('← Назад', 'top:' + period + ':' + (page - 1))] : []),
      ...(page + 1 < pages ? [button('Вперёд →', 'top:' + period + ':' + (page + 1))] : []),
    ]);
  return { text: lines.join('\n'), icons, rows };
}

function achievements(players, id, now) {
  const p = players[id];
  // The retired news badge and the current crown aren't permanent forecast awards.
  const earned = Object.keys(badges).filter(k => k !== 'leader' && p?.badges?.includes(k));
  const rank = standings(players, 'all', now).find(r => r.id === String(id))?.rank;
  if (crown(rank, p?.all.n)) earned.push('leader');
  return { p, rank, earned };
}

function goals({ p, rank, earned }) {
  const targets = {
    streak: [Math.max(0, p?.run ?? 0), 3, 'попаданий подряд'],
    race: [p?.race?.hits ?? 0, 3, 'побед в гонках'],
    oracle: [p?.rates ?? 0, 2, 'верных прогнозов по ставке ЦБ'],
    master: [p?.all.hits ?? 0, 25, 'попаданий'],
  };
  if (rank === 1 && p.all.n < 5) targets.leader = [p.all.n, 5, 'прогнозов · удержи №1'];
  const progress = {};
  let closest,
    remaining = Infinity;
  for (const [k, [done, required, label]] of Object.entries(targets)) {
    if (earned.includes(k)) continue;
    progress[k] = done + '/' + required + ' ' + label;
    // A streak can start in any round. Don't suggest a rate decision or
    // race that the player hasn't tried yet over the next regular forecast.
    if ((done || k === 'streak') && required - done < remaining) {
      closest = k;
      remaining = required - done;
    }
  }
  if (!earned.includes('first')) closest = 'first';
  if (p?.run <= -2 && !earned.includes('back')) {
    closest = 'back';
    progress.back = 'два промаха подряд, теперь нужно попасть';
  }
  closest ??= ['streak', 'race', 'oracle', 'solo', 'rare'].find(k => !earned.includes(k));
  const next = closest && badges[closest][1] + ' · ' + (progress[closest] ?? badges[closest][2]);
  return { progress, next };
}

function scoreLine({ p, rank }) {
  return [
    p.hidden ? 'Место скрыто' : '№' + rank,
    signed(p.all.points) + ' очк.',
    'попаданий ' + p.all.hits + '/' + p.all.n,
    ...(p.run > 1 ? ['🔥×' + p.run] : []),
  ].join(' · ');
}

export function myScore(players, id, now) {
  const profile = achievements(players, id, now);
  const { p, earned } = profile;
  const lines = [p?.all.n ? scoreLine(profile) : firstRound, 'Ачивки · ' + count(earned, badges)];
  const { next } = goals(profile);
  if (next) lines.push('Цель · ' + next);
  return lines.join('\n').slice(0, 190);
}

// Only visible game results can be added to a public profile.
export function publicProfile(players, id, now, round) {
  const p = players[id];
  const vote = round?.votes?.[id];
  if (p?.hidden || vote?.left) return [];
  const pending = [];
  if (round) {
    const asset =
      round.symbols?.join(' / ') ?? (round.kind === 'rate' ? 'Ставка ЦБ' : (round.code ?? 'Раунд'));
    const voted = vote?.name && vote.choice != null;
    const state =
      voted && now < round.check
        ? 'Прогноз принят · итог после ' + roundTime(round, round.check)
        : active(round, now);
    pending.push(['🔮', asset + ' · ' + state]);
  }
  if (!p?.all.n) return pending.length ? pending : [['🔮', 'Первый прогноз · /quiz']];
  const profile = achievements(players, id, now);
  const lines = [['🏆', scoreLine(profile)]];
  if (p.race?.n) lines.push(['🏁', 'Гонки · ' + p.race.hits + '/' + p.race.n]);
  for (const key of profile.earned) {
    const [icon, title, rule] = badges[key];
    lines.push([icon, title + ' · ' + rule]);
  }
  return [...lines, ...pending];
}

export function card(players, id, now) {
  const profile = achievements(players, id, now);
  const { p, earned } = profile;
  const { next } = goals(profile);
  const lines = ['Прогнозы · ' + count(earned, badges) + ' ачивок'];
  const icons = ['🔮'];
  lines.push(p?.all.n ? scoreLine(profile) : firstRound);
  if (p?.race?.n) lines.push('Гонки · ' + p.race.hits + '/' + p.race.n);
  if (p?.news?.n) lines.push('Архив квизов · ' + p.news.hits + '/' + p.news.n);
  if (next) lines.push('', 'Цель · ' + next);
  if (earned.length) lines.push('');
  for (const k of earned) {
    const [icon, title, rule] = badges[k];
    icons[lines.length] = icon;
    lines.push(title + ' · ' + rule);
  }
  return {
    text: lines.join('\n'),
    icons,
    rows: [
      [button('Все ачивки', 'all'), investments],
      [button('Правила', 'rules'), { text: 'Меню', callback_data: 'home' }],
    ],
  };
}

export function collection(finance = false, players, id, now, earnedFinance) {
  const catalog = finance ? accountBadges : badges;
  const profile = !finance && id != null ? achievements(players, id, now) : null;
  const earned = finance
    ? Array.isArray(earnedFinance)
      ? earnedFinance
      : earnedFinance?.earned
    : profile?.earned;
  const progress = profile ? goals(profile).progress : {};
  const heading = finance ? 'Ачивки за портфель' : 'Ачивки за прогнозы';
  const lines = [heading + (earned ? ' · ' + count(earned, catalog) : ''), ''];
  const icons = [finance ? '💎' : '🔮'];
  for (const [k, [icon, title, rule]] of Object.entries(catalog)) {
    icons[lines.length] = icon;
    lines.push((earned?.includes(k) ? '✓ ' : '') + title + ' · ' + (progress[k] ?? rule));
  }
  return {
    text: lines.join('\n'),
    icons,
    rows: [finance ? [button('← Портфель', 'money')] : back],
  };
}

export function portfolio(data) {
  const heading = 'Портфель' + (data?.earned ? ' · ' + count(data.earned, accountBadges) : '');
  const lines = [heading + (data?.shared ? ' · видно в /info группы' : ' · только тебе'), ''];
  const icons = ['💎'];
  const rows = [];
  if (!data) lines.push('Подключить счета · /connect');
  else if (data.unavailable)
    lines.push('Нет свежего расчёта. Проверь /status и обнови через /profit в личке.');
  else {
    for (const k of data.earned) {
      const [icon, title, rule] = accountBadges[k];
      icons[lines.length] = icon;
      lines.push(title + ' · ' + rule);
    }
    if (!data.earned.length) lines.push('Пока нет значков.');
    if (data.partial) lines.push('Выплаты пока проверить не удалось.');
  }
  if (data?.shared) rows.push([button('Скрыть из /info', 'info-off')]);
  else if (data?.revision) rows.push([button('Показывать в /info…', 'info-on')]);
  if (data?.earned?.length && rows[0]) rows[0].push(button('Поделиться одним', 'choose'));
  rows.push([button('Все ачивки', 'conditions'), forecasts]);
  return { text: lines.join('\n'), icons, rows };
}

export function infoPreview(data, token) {
  const titles = data.earned.map(k => accountBadges[k][1]);
  return {
    text: [
      'Показывать финансовые ачивки в группе?',
      titles.length ? 'Сейчас · ' + titles.join(', ') : 'Пока нет значков.',
      'Твой /info покажет все текущие и будущие значки. По названиям можно узнать о выплатах или просадке. Суммы и бумаги останутся в личке.',
      'После отключения старые сообщения останутся в чате.',
    ].join('\n\n'),
    rows: [[button('Отмена', 'money'), button('Включить', 'ok:' + token)]],
  };
}

export const rules = {
  text: [
    'Правила',
    'Голос открытый. Выбор один, без замены.',
    'Попадание +2 · промах −1 · пропуск 0. В /top попадаешь после первого результата. Корона у лидера общего топа с 5+ прогнозами.',
    'На графике в вопросе — 30 минут истории цены. Через минуту после закрытия опроса стартует прогноз на 15 минут.',
    'Гонка — лучший результат в процентах. Пробой — первое закрытие минуты на уровне или за ним. Боковик включает границы.',
    'Мосбиржа отдаёт свечи с задержкой. Если нет данных или голоса не сошлись, раунд без очков.',
  ].join('\n\n'),
  icons: ['🦆'],
  rows: [[button('Мои данные', 'settings'), ...back]],
};

export function result(q, fact, stats) {
  const sources = fact.sources ?? (fact.source ? [{ url: fact.source }] : []);
  if (fact.void)
    return {
      text: (fact.proof ?? 'Раунд снят. Нет данных.') + ' Без очков.',
      icons: ['🦆'],
    };
  const text = [q.mode === 'race' ? '🏁 ' + q.options[fact.win] : q.options[fact.win], fact.proof];
  const icons = [q.mode === 'race' ? null : '😎'];
  if (!stats) text.push('Не удалось сверить голоса. Без очков.');
  else if (!stats.n) text.push('Нет голосов.');
  else {
    if (q.kind === 'market' && !stats.hits) {
      icons[text.length] = '🎰';
      text.push('Казино забрало раунд.');
    } else text.push('Угадали ' + stats.hits + ' из ' + stats.n);
    if (stats.winners?.length) {
      const names = stats.winners.map(w => w.name + (w.run > 1 ? ' 🔥×' + w.run : ''));
      text.push('+2 · ' + names.join(', '));
    }
    if (stats.highlight) {
      const [icon, title, rule] = badges[stats.highlight.k];
      icons[text.length] = icon;
      text.push(stats.highlight.name + ' · «' + title + '» · ' + rule);
    }
  }

  return { text: text.join('\n'), icons, sources, chart: fact.chart };
}

export function pollBody(q, icons) {
  const icon = '🔮';
  const data = {
    type: 'regular',
    is_anonymous: false,
    allows_multiple_answers: false,
    allows_revoting: false,
    hide_results_until_closes: false,
    allow_adding_options: false,
    shuffle_options: false,
    protect_content: true,
    // Let stopPoll return the final counts first. Telegram still closes it if the bot is offline.
    close_date: Math.floor(q.close / 1000) + 5,
    question: icon + ' ' + q.question,
    description: q.kind === 'market' ? q.note : [q.note, 'До ' + time(q.close)].filter(Boolean).join(' · '),
    options: q.options.map((text, i) => {
      if (q.mode === 'race') return { text };
      const sign = ['📉', '➡️', '📈'][i];
      const id = icons?.get(sign.replace('\ufe0f', ''));
      return {
        text: sign + ' ' + text,
        ...(id
          ? { text_entities: [{ type: 'custom_emoji', offset: 0, length: sign.length, custom_emoji_id: id }] }
          : {}),
      };
    }),
  };
  if (icons?.has(icon))
    data.question_entities = [
      { type: 'custom_emoji', offset: 0, length: icon.length, custom_emoji_id: icons.get(icon) },
    ];
  return data;
}

function roundTime(q, t) {
  return q.kind === 'market' ? new Date(t + 10800000).toISOString().slice(11, 16) + ' МСК' : time(t);
}
export function active(q, now) {
  if (now < q.close) return 'Голосование до ' + roundTime(q, q.close);
  return now < q.check
    ? 'Итог после ' + roundTime(q, q.check)
    : q.market === 'moex'
      ? 'Ждём свечи Мосбиржи · до ' + roundTime(q, q.expires)
      : 'Ждём данные';
}
