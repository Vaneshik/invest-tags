import { badges, standings } from './score.mjs';
import { accountBadges } from '../portfolio/badges.mjs';

export const button = (text, action, icon) => ({
  text,
  callback_data: 'g:' + action,
  ...(icon ? { icon } : {}),
});
export const tabs = [[button('Прогнозы', 'card', '🎓'), button('Мои счета', 'money', '💎')]];
const back = [button('← Зачётка', 'card')];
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

export function top(players, period, now, page = 0) {
  const list = standings(players, period, now);
  const pages = Math.max(1, Math.ceil(list.length / 10));
  page = Math.min(page, pages - 1);
  const news = period === 'news';
  const lines = [
    news
      ? 'Архив квизов'
      : period === 'race'
        ? 'Гонки · за всё время'
        : 'Прогнозы · ' + labels[period].toLowerCase(),
    '',
  ];
  const icons = ['🏆'];
  for (const row of list.slice(page * 10, page * 10 + 10)) {
    const pos = row.rank === null ? '·' : row.rank + '.';
    const value = news ? row.hits + ' из ' + row.n : signed(row.points) + ' · ' + row.hits + ' из ' + row.n;
    if (row.rank === 1) icons[lines.length] = '👑';
    lines.push(pos + ' ' + row.name + '   ' + value);
  }
  if (!list.length) lines.push('Пока пусто · /quiz');
  else if (list.some(row => row.rank === null)) lines.push('', 'Место после 5 прогнозов.');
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
  const earned = [...(p?.badges ?? [])];
  const rank = standings(players, 'all', now).find(r => r.id === String(id))?.rank;
  if (rank === 1) earned.push('leader');
  return { rank, earned };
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
  const { rank, earned } = achievements(players, id, now);
  const stats = [
    ...(rank ? ['№' + rank] : []),
    signed(p.all.points) + ' очк.',
    'попаданий ' + p.all.hits + '/' + p.all.n,
    ...(p.run > 1 ? ['🔥×' + p.run] : []),
  ];
  const lines = [['🏆', stats.join(' · ')]];
  if (!rank) lines.push([null, 'Для рейтинга · ' + p.all.n + '/5 прогнозов']);
  if (p.race?.n) lines.push(['🏁', 'Гонки · ' + p.race.hits + '/' + p.race.n]);
  for (const key of earned) {
    if (!Object.hasOwn(badges, key)) continue;
    const [icon, title] = badges[key];
    lines.push([icon, title]);
  }
  return [...lines, ...pending];
}

export function card(players, id, now) {
  const p = players[id];
  const { rank, earned } = achievements(players, id, now);
  const lines = [
    'Твоя зачётка',
    '',
    signed(p?.all.points ?? 0) + ' очк. · попаданий ' + (p?.all.hits ?? 0) + '/' + (p?.all.n ?? 0),
    ...(p?.race?.n ? ['Гонки · ' + p.race.hits + '/' + p.race.n] : []),
    ...(p?.run > 1 ? ['🔥 Попаданий подряд — ' + p.run] : []),
    ...(p?.news.n ? ['Архив квизов — ' + p.news.hits + ' из ' + p.news.n] : []),
    p?.hidden
      ? 'Место скрыто'
      : rank
        ? 'Место в топе — ' + rank
        : 'До места в топе — ' + Math.max(0, 5 - (p?.all.n ?? 0)) + ' прогн.',
    '',
  ];
  const icons = ['📕'];
  if (!earned.length) lines.push('Первый значок — за верный прогноз в /quiz.');
  for (const k of earned) {
    const [icon, title] = badges[k] ?? ['📕', 'Читал перед парой'];
    icons[lines.length] = icon;
    lines.push(title);
  }
  return {
    text: lines.join('\n'),
    icons,
    rows: [
      [button('Все ачивки', 'all'), button('За портфель', 'money')],
      [button('Правила', 'rules'), { text: 'Меню', callback_data: 'home' }],
    ],
  };
}

export function collection(finance = false) {
  const entries = Object.values(finance ? accountBadges : badges);
  return {
    text: [
      finance ? 'Личные ачивки за счета' : 'Ачивки за прогнозы',
      '',
      ...entries.map(([, title, desc]) => title + ' · ' + desc),
    ].join('\n'),
    icons: ['🎓', null, ...entries.map(([icon]) => icon)],
    rows: [finance ? [button('← За портфель', 'money')] : back],
  };
}

export function portfolio(data) {
  const lines = [data?.shared ? 'За портфель · видно в /info' : 'За портфель · только тебе', ''];
  const icons = ['💎'];
  const rows = [];
  if (!data) lines.push('Подключить счета · /connect');
  else if (data.unavailable)
    lines.push('Нет свежего расчёта. Проверь /status и обнови через /profit в личке.');
  else {
    for (const k of data.earned) {
      const [icon, title] = accountBadges[k];
      icons[lines.length] = icon;
      lines.push(title);
    }
    if (!data.earned.length) lines.push('Пока нет значков.');
    if (data.partial) lines.push('Выплаты пока проверить не удалось.');
  }
  if (data?.shared) rows.push([button('Скрыть из /info', 'info-off')]);
  else if (data?.revision) rows.push([button('Показывать в /info…', 'info-on')]);
  if (data?.earned?.length) rows[0].push(button('Поделиться одним', 'choose'));
  rows.push([button('Условия', 'conditions'), ...back]);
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
    'Попадание +2 · промах −1 · пропуск 0. Место в /top после 5 прогнозов.',
    'Голосуем 5 минут. Через минуту после закрытия берём стартовую цену. На графике в вопросе — прошлое движение.',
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
      icons[text.length] = '🦆';
      text.push('Казино забрало раунд.');
    } else text.push('Угадали ' + stats.hits + ' из ' + stats.n);
    if (stats.winners?.length) {
      const names = stats.winners.map(w => w.name + (w.run > 1 ? ' 🔥×' + w.run : ''));
      text.push('+2 · ' + names.join(', '));
    }
    if (stats.highlight) {
      const [icon, title] = badges[stats.highlight.k];
      icons[text.length] = icon;
      text.push(stats.highlight.name + ' получает «' + title + '».');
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
  return now < q.check ? 'Итог после ' + roundTime(q, q.check) : 'Ждём данные';
}
