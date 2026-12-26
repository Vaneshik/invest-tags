import { DAY, day, calculatedAt } from '../portfolio/returns.mjs';

const moscow = { timeZone: 'Europe/Moscow' };
const date = t => new Date(t).toLocaleDateString('ru-RU', moscow);
const stamp = t => new Date(t).toLocaleString('ru-RU', moscow) + ' МСК';
const windows = [30, 365];

function percent(value) {
  if (!Number.isFinite(value)) return null;
  return (value > 0 ? '+' : '') + value.toFixed(2) + '%';
}

export function counts(data) {
  if (!data.connections) return { count: data.ids.length, tokenCount: 1, overlap: 0 };
  const active = data.connections.filter(c => !c.disabled);
  const ids = active.flatMap(c => c.ids);
  const count = new Set(ids).size;
  return { count, tokenCount: active.length, overlap: ids.length - count };
}

export function receipt(data) {
  const last = data.history.at(-1);
  return {
    ...counts(data),
    stamp: last ? stamp(calculatedAt(data)) : '',
    paused: !!data.paused,
    tag: data.published || '',
    tagPending: !!data.tagPending,
    noTag: !!data.noTag,
    values: windows.map((_, i) => percent(data.twr?.[i]) ?? 'недоступно'),
  };
}

function summary(data) {
  const { count, tokenCount, overlap } = counts(data);
  const disabled = data.connections?.filter(c => c.disabled) ?? [];
  const lines = ['Активных токенов — ' + tokenCount + ' · Счетов — ' + count];
  if (overlap) lines.push('Повторяющиеся счета учтены один раз.');
  if (disabled.length)
    lines.push(
      'Нет доступа по токенам — ' +
        disabled
          .slice(0, 8)
          .map(c => '№' + c.number)
          .join(', ') +
        (disabled.length > 8 ? '…' : '') +
        '. Откройте /tokens для замены или удаления.'
    );
  return lines;
}

function tagState(data) {
  if (data.noTag) return 'Для админов и владельца вместо тега — /profit в группе.';
  if (data.tagPending) return 'Обновление тега отложено. Бот повторит попытку.';
  return data.published ? 'Тег — ' + data.published : 'Тег пока не установлен.';
}

const rubles = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  signDisplay: 'exceptZero',
});

export async function confirmConnection(id, data, tell, action = { mode: 'add' }, added = []) {
  const result = receipt(data);
  const heading =
    action.mode === 'replace'
      ? 'Токен №' + action.number + ' заменён'
      : action.first === false
        ? 'Токены добавлены'
        : 'Т‑Инвестиции подключены';
  const lines = [heading, ...summary(data)];
  if (added.length && action.mode === 'add')
    lines.push('Подключены по порядку ввода — ' + added.map(n => '№' + n).join(', '));
  if (data.paused) lines.push('Расчёт приостановлен. Для части счетов нужен новый доступ.');
  else
    lines.push(
      'Снимок — ' + result.stamp,
      '',
      'TWR за 30 дней — ' + result.values[0],
      'TWR за 365 дней — ' + result.values[1],
      tagState(data)
    );
  try {
    await tell(id, lines.join('\n'));
    return { ...result, added, notified: true };
  } catch {
    return { ...result, added, notified: false };
  }
}

const missingReason = {
  currency: 'для расчёта не хватает валютной оценки',
  transfer: 'не удалось оценить перевод или движение средств',
  quantity: 'не сходится количество бумаг на начало периода',
  balance: 'не сходится стоимость портфеля',
  movement: 'в истории есть неподдерживаемая операция',
  positions: 'не удалось восстановить состав портфеля',
  quote: 'нет цены закрытия для одной из позиций',
  bond: 'не удалось оценить облигацию с учётом купона',
  history: 'не удалось загрузить историю за период',
  capital: 'нет положительной базы для расчёта процента',
};

function diagnostic(data) {
  const issue = data.issue ?? data.lastIssue;
  if (!issue || (!data.issue && Date.now() - issue.time >= DAY)) return [];
  const reason = {
    close: 'нет цены закрытия',
    nominal: 'нет номинала облигации',
    interest: 'нет НКД',
    operations: 'нет истории операций',
    bank: 'не удалось получить данные Т‑Банка',
  }[issue.stage];
  if (!reason) return [];
  const detail = [
    issue.ticker,
    reason + (issue.at ? ' за ' + date(issue.at) : ''),
    issue.status === 0 ? 'ошибка связи' : issue.status ? 'HTTP ' + issue.status : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const note = data.issue ? 'Сбой' : 'Расчёт восстановлен. Прошлый сбой';
  return [note + ' ' + stamp(issue.time) + ' — ' + detail];
}

export function statusText(data) {
  const intro = summary(data);
  if (data.paused)
    return [
      ...intro,
      '',
      'Публикация приостановлена. Не все счета доступны. Проверьте токены через /tokens. Замените или уберите токен с потерянным доступом.',
    ].join('\n');
  if (data.recalculate || !data.history.length)
    return [...intro, 'Идёт пересчёт. Повторите /status позже.'].join('\n');
  const last = data.history.at(-1);
  const values = windows.map((days, i) => {
    const start = data.history[0].time;
    const label = days + ' дней — ';
    const profit = data.profits?.[i];
    const metrics = [
      ['TWR', data.twr?.[i]],
      ['Modified Dietz', data.returns?.[i]],
      ['Сумма дневных (Т‑Банк)', data.dailySum?.[i]],
    ];
    if (Number.isFinite(profit) || metrics.some(([, v]) => Number.isFinite(v))) {
      const lines = [days + ' дней', 'Прибыль — ' + (Number.isFinite(profit) ? rubles.format(profit) : '—')];
      for (const [name, value] of metrics) lines.push(name + ' — ' + (percent(value) ?? 'нет данных'));
      if (data.dailyFrom?.[i])
        lines.push('TWR и сумма дневных с первого ненулевого остатка — ' + date(data.dailyFrom[i]) + '.');
      if (metrics.some(([, v]) => v == null))
        lines.push(missingReason[data.reasons?.[i]] ?? 'Не хватает дневных данных для полного расчёта.');
      return lines.join('\n');
    }
    const reason = missingReason[data.reasons?.[i]];
    if (reason) return label + reason;
    if (day(last.time) - day(start) < days)
      return label + 'не удалось восстановить историю. Снимки ожидаются с ' + date(start + days * DAY);
    return label + 'нет снимка или точный расчёт недоступен';
  });
  return [
    ...intro,
    data.asOf
      ? 'Не удалось обновить. Расчёт на ' + stamp(data.asOf)
      : 'Последний снимок — ' + stamp(last.time),
    ...diagnostic(data),
    '',
    values.join('\n\n'),
    '',
    tagState(data),
  ].join('\n');
}

const button = (text, callback_data) => ({ text, callback_data });
export function tokenMenu(data, page = 0) {
  const entries = data?.connections ?? [];
  const pageSize = 5;
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  const current = Math.min(pages - 1, Math.max(0, page));
  const lines = entries.length
    ? ['Подключённые токены', ...summary(data)]
    : ['Пока нет подключённых токенов. Добавьте первый в мини-приложении.'];
  const keyboard = [];
  const choose = [];
  for (const c of entries.slice(current * pageSize, (current + 1) * pageSize)) {
    const name = '№' + c.number;
    lines.push(
      '',
      name +
        ' · ' +
        date(c.added) +
        ' · ' +
        (c.disabled
          ? 'нет доступа'
          : 'счетов — ' + c.ids.length + (c.unavailable?.length ? ', доступ сокращён' : ''))
    );
    if (entries.length === 1)
      keyboard.push([button('Заменить', 'replace:' + c.ref), button('Убрать', 'remove:' + c.ref)]);
    else choose.push(button(name, 'token:' + c.ref));
  }
  if (choose.length) keyboard.push(choose);
  const nav = [];
  if (current > 0) nav.push(button('← Назад', 'page:' + (current - 1)));
  if (current + 1 < pages) nav.push(button('Дальше →', 'page:' + (current + 1)));
  if (nav.length) keyboard.push(nav);
  keyboard.push([button('Добавить', 'add')]);
  lines.push('', 'Не отправляй токены в чат. Удалить все — /disconnect.');
  return { text: lines.join('\n'), keyboard };
}

export function removalMenu(entry, last, nonce) {
  const text =
    'Убрать токен №' +
    entry.number +
    '? ' +
    (last
      ? 'Это последнее подключение. Бот удалит историю и снимет свой тег.'
      : 'Бот пересчитает результат по оставшимся счетам.') +
    ' Отозвать сам токен можно в Т‑Банке.';
  return {
    text,
    keyboard: [[button('Да, убрать №' + entry.number, 'confirm:' + nonce), button('Отмена', 'page:0')]],
  };
}

export function incomeText(periods) {
  const labels = { COUPON: 'Купоны', DIVIDEND: 'Дивиденды', DIV_EXT: 'Выплаты дивидендов на карту' };
  const fmt = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const lines = ['Выплаты по всем подключённым счетам'];
  for (const { days, totals } of periods) {
    lines.push('', 'За ' + days + ' дней');
    for (const [kind, label] of Object.entries(labels)) {
      if (kind === 'DIV_EXT' && !totals[kind]) continue;
      const amounts = Object.entries(totals[kind] ?? {})
        .sort()
        .map(
          ([currency, value]) => fmt.format(Number(value) / 1e9) + ' ' + (currency === 'RUB' ? '₽' : currency)
        );
      lines.push(label + ' — ' + (amounts.join(', ') || 'нет выплат'));
    }
  }
  lines.push('', 'Выплаты входят в доходность. Отдельные списания налогов здесь не вычтены.');
  return lines.join('\n');
}
