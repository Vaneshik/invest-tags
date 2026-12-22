import { badges, standings } from './score.mjs';
import { accountBadges } from '../portfolio/badges.mjs';

export const button = (text, action, icon) => ({
  text,
  callback_data: 'g:' + action,
  ...(icon ? { icon } : {}),
});
export const tabs = [[button('Прогнозы', 'card', '🎓'), button('Мои счета', 'money', '💎')]];
const settings = [button('Правила', 'rules'), button('Мои данные', 'settings')];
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
        : 'Топ прогнозов · ' + labels[period].toLowerCase(),
    '',
  ];
  const icons = ['🏆'];
  for (const row of list.slice(page * 10, page * 10 + 10)) {
    const pos = row.rank === null ? '·' : row.rank + '.';
    const value = news ? row.hits + ' из ' + row.n : signed(row.points) + ' · ' + row.hits + ' из ' + row.n;
    if (row.rank === 1) icons[lines.length] = '👑';
    lines.push(pos + ' ' + row.name + '   ' + value);
  }
  if (!list.length) lines.push('Пока пусто. Открой /quiz и проголосуй.');
  else
    lines.push(
      '',
      news
        ? 'Место по числу верных ответов.'
        : period === 'race'
          ? 'Очки · победы из гонок.'
          : 'Очки · попадания из попыток. Для места нужно 5 прогнозов.'
    );
  const rows = [
    Object.entries(labels).map(([k, v]) => button((k === period ? '✓ ' : '') + v, 'top:' + k + ':0')),
  ];
  if (pages > 1)
    rows.push([
      ...(page ? [button('← Назад', 'top:' + period + ':' + (page - 1))] : []),
      ...(page + 1 < pages ? [button('Вперёд →', 'top:' + period + ':' + (page + 1))] : []),
    ]);
  return { text: lines.join('\n'), icons, rows };
}

export function card(players, id, now) {
  const p = players[id];
  const earned = [...(p?.badges ?? [])];
  const rank = standings(players, 'all', now).find(r => r.id === String(id))?.rank;
  if (rank === 1) earned.push('leader');
  const lines = [
    'Твоя зачётка',
    '',
    'Прогнозы — ' +
      (p?.all.hits ?? 0) +
      ' из ' +
      (p?.all.n ?? 0) +
      ' · ' +
      signed(p?.all.points ?? 0) +
      ' очк.',
    'Гонки — ' + (p?.race?.hits ?? 0) + ' из ' + (p?.race?.n ?? 0),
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
  if (!earned.length)
    lines.push('За первый верный прогноз получишь «Допуск к лабе». Начни с /quiz в группе.');
  for (const k of earned) {
    const [icon, title, desc] = badges[k] ?? ['📕', 'Читал перед парой', 'Три победы в архивных квизах'];
    icons[lines.length] = icon;
    lines.push(title + ' · ' + desc);
  }
  return {
    text: lines.join('\n'),
    icons,
    rows: [
      ...tabs,
      [button('Все ачивки', 'all')],
      settings,
      [{ text: 'Главное меню', callback_data: 'home' }],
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
    rows: tabs,
  };
}

export function portfolio(data) {
  const lines = ['Мои счета · только тебе', ''];
  const icons = ['💎'];
  const rows = [...tabs];
  if (!data)
    lines.push('Нет подключённых счетов. Подключить — /connect. Играть в группе можно без подключения.');
  else if (data.unavailable)
    lines.push('Нет свежего расчёта. Проверь /status и обнови через /profit в личке.');
  else {
    for (const k of data.earned) {
      const [icon, title, rule] = accountBadges[k];
      icons[lines.length] = icon;
      lines.push(title + ' · ' + rule);
    }
    if (!data.earned.length) lines.push('Пока нет подтверждённых значков.');
    if (data.partial) lines.push('Выплаты пока проверить не удалось.');
    if (data.earned.length) rows.push([button('Поделиться значком…', 'choose')]);
  }
  lines.push('', 'На игровой топ не влияет. Публикация только после подтверждения.');
  rows.push([button('Условия', 'conditions')]);
  return { text: lines.join('\n'), icons, rows };
}

export const rules = {
  text: [
    'Как играем',
    '',
    '/quiz в группе открывает один общий опрос. Голос и имя видны другим. Ответить можно один раз. После итога сразу доступен новый вопрос.',
    'Прогнозы · за верный ответ +2 из трёх вариантов, за ошибку −1. Пропуск и отмена — 0. От пяти прогнозов есть место в /top. Равный счёт — одно место.',
    'В рыночном раунде даём 5 минут на выбор. Через минуту после закрытия голосования начинается гонка, пробой уровня или прогноз цены на 30 минут. Итог по минутным свечам. Гонки также входят в отдельный топ.',
    'Если источник не подтвердил исход или голоса не сошлись, очки не меняем. /badges — твои значки и настройки.',
  ].join('\n\n'),
  icons: ['🦆'],
  rows: [tabs[0], [button('Мои данные', 'settings')]],
};

export function result(q, fact, stats) {
  const rows = [fact.sources ?? [{ text: 'Источник', url: fact.source }]];
  if (fact.void)
    return {
      text:
        (fact.proof ?? 'Раунд снят. Не дождались данных от источника.') + ' Без очков. Новый раунд — /quiz.',
      ...(fact.sources ? { rows } : {}),
      icons: ['🦆'],
    };
  const text = [(q.mode === 'race' ? 'Гонку забирает ' : 'Итог — ') + q.options[fact.win], fact.proof];
  const icons = ['😎'];
  if (!stats) text.push('Не удалось сверить все голоса. Очки без изменений.');
  else if (!stats.n) text.push('В этот раз без зачётных голосов.');
  else {
    text.push(
      'Угадали ' +
        stats.hits +
        ' из ' +
        stats.n +
        '. ' +
        (q.kind === 'news'
          ? 'Попадание в зачёт квизов.'
          : 'За попадание +' + (q.options.length - 1) + ', за промах −1.')
    );
    if (q.kind === 'market' && !stats.hits) {
      icons[text.length] = '🦆';
      text.push('Казино забрало раунд.');
    } else if (stats.winners?.length) {
      const names = stats.winners.map(w => w.name + (w.run > 1 ? ' 🔥×' + w.run : ''));
      text.push('+2 очка · ' + names.join(', '));
    }
    if (stats.highlight) {
      const [icon, title] = badges[stats.highlight.k];
      icons[text.length] = icon;
      text.push(stats.highlight.name + ' получает «' + title + '».');
    }
  }
  text.push('', '/quiz — ещё раунд  ·  /top');
  return { text: text.join('\n'), icons, rows, chart: fact.chart };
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
    description: [
      q.note,
      'Голосуем до ' + time(q.close) + ' · итог с ' + time(q.check) + '.',
      '+2 за попадание, −1 за промах. Голос публичный, поменять нельзя. /top · скрыть место в /badges',
    ]
      .filter(Boolean)
      .join('\n'),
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

export function active(q, now) {
  return (
    'Нажми на цитату, чтобы открыть прогноз.\n' +
    (now < q.close
      ? 'Голосование до ' + time(q.close)
      : now < q.check
        ? 'Голоса закрыты. Проверка с ' + time(q.check)
        : 'Ждём данные до ' + time(q.expires)) +
    '.'
  );
}
