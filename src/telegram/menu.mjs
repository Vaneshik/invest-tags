import { counts } from './messages.mjs';

export const commands = [
  ['info', 'Мой профиль · доходность и ачивки'],
  ['start', 'Главное меню'],
  ['connect', 'Подключить счета'],
  ['profit', 'Обновить доходность'],
  ['status', 'Доходность и прибыль'],
  ['income', 'Купоны и дивиденды'],
  ['badges', 'Зачётка'],
  ['tokens', 'Управление токенами'],
  ['help', 'Помощь'],
  ['disconnect', 'Отключить все счета и удалить историю'],
].map(([command, description]) => ({ command, description }));

export async function registerMenu(tg, chatId, withNews = false) {
  const extra = withNews ? [{ command: 'news', description: '🦆 Новости за сутки' }] : [];
  const menus = [{ scope: { type: 'all_private_chats' }, commands: [...commands, ...extra] }];
  if (chatId)
    menus.push({
      scope: { type: 'chat', chat_id: chatId },
      commands: [
        { command: 'info', description: 'Мой профиль · доходность и ачивки' },
        { command: 'profit', description: 'Обновить и показать доходность' },
        { command: 'quiz', description: '🔮 Прогноз' },
        { command: 'top', description: '🏆 Рейтинг' },
        ...extra,
      ],
    });
  for (const menu of menus) await tg('setMyCommands', menu);
  await tg('setChatMenuButton', { menu_button: { type: 'commands' } });
  for (const menu of menus) await tg('setMyCommands', { ...menu, language_code: 'ru' });
}

// Telegram can acknowledge a new default but keep returning the old Web App.
// Apply an explicit override on the first private command, without storing IDs on disk.
export function privateCommandMenu(tg) {
  const ready = new Set();
  return async message => {
    const id = message?.chat?.id;
    if (
      !id ||
      message.chat.type !== 'private' ||
      message.from?.id !== id ||
      message.from.is_bot ||
      message.forward_origin ||
      message.via_bot ||
      !message.text?.startsWith('/') ||
      ready.has(id)
    )
      return;
    try {
      await tg('setChatMenuButton', { chat_id: id, menu_button: { type: 'commands' } });
      if (ready.size >= 512) ready.delete(ready.values().next().value);
      ready.add(id);
    } catch {
      // The command itself still works. Retry on the next interaction.
    }
  };
}

export const button = (text, callback_data) => ({ text, callback_data });
export const homeRow = [button('Меню', 'home')];
export const reports = [button('Доходность', 'status'), button('Выплаты', 'income')];
export const guide = [button('Где взять токен?', 'guide')];
export const back = [homeRow];
const achievements = button('Зачётка', 'g:card');

export function home(data) {
  if (!data || data.removing)
    return {
      icon: '🦆',
      text: 'VT GAMBLING\nПрогнозы в группе — /quiz. Для тега с доходностью подключи Т‑Инвестиции.\n\nТокен только для чтения. Не отправляй его в чат.',
      keyboard: [[button('Подключить счета', 'add')], [achievements, button('Помощь', 'help')]],
    };
  const n = counts(data);
  const state = data.paused
    ? 'Часть счетов недоступна. Проверь токены.'
    : data.noTag
      ? 'Показать доходность в группе — /profit'
      : data.tagPending
        ? 'Обновление тега отложено'
        : data.published || 'Тег пока не установлен';
  return {
    icon: '🦆',
    text: [state, 'Счетов — ' + n.count + ' · токенов — ' + n.tokenCount].join('\n'),
    keyboard: [reports, [button('Токены', 'page:0'), achievements]],
  };
}

export const guides = {
  help: {
    text: [
      'В группе',
      '/quiz — прогноз · /top — рейтинг',
      '/info — мои проценты и игровые ачивки',
      '/profit — обновить проценты и тег',
      '',
      'В личке',
      '/info — мой профиль и видимость ачивок',
      '/badges — зачётка и правила игры',
      '/status — доходность и прибыль',
      '/income — купоны и дивиденды',
      '/tokens — добавить или заменить токен',
      '/disconnect — удалить счета и историю',
    ].join('\n'),
    keyboard: [guide, [button('Расчёт', 'method'), button('Доступ', 'privacy'), ...homeRow]],
  },
  guide: {
    text: [
      'Как получить токен',
      '',
      '1. На сайте Т‑Банка откройте настройки профиля Т‑Инвестиций и раздел API.',
      '2. Выберите «Только чтение» и нужный счёт. Можно выпустить токен на все счета.',
      '3. Вставьте токен в мини-приложение. Каждый токен вводите в отдельное поле.',
      '',
      'Не присылайте токен в этот чат. Если отправили, отзовите его в банке.',
    ].join('\n'),
    keyboard: [
      [{ text: 'Инструкция Т‑Банка ↗', url: 'https://developer.tbank.ru/invest/intro/intro/token' }],
      [button('Подключить', 'add')],
      homeRow,
    ],
  },
  method: {
    text: [
      'М — 30 дней · Г — 365 дней',
      '',
      'Считаем общий результат брокерских счетов и ИИС в рублях. Повторяющиеся счета учитываем один раз.',
      'Из изменения стоимости вычитаем пополнения и прибавляем выводы. В теге и /profit показываем TWR — дневные доходности объединяем с учётом сложного процента. Купоны, дивиденды и списания уже влияют на стоимость портфеля.',
      '',
      'В /status также есть Modified Dietz — прибыль относительно взвешенного капитала, и сумма дневных процентов для сравнения с аналитикой Т‑Банка.',
      'Если нет снимка, восстанавливаем портфель по операциям и ценам закрытия. Прочерк — недостаточно данных для периода.',
      'В /income показаны суммы выплат без вычета налогов, списанных отдельной операцией.',
    ].join('\n'),
    keyboard: [[reports[0], ...homeRow]],
  },
  privacy: {
    text: [
      'Доступ к данным',
      '',
      'Токены хранятся зашифрованными. Оператор сервера технически может прочитать их и ваш портфель. Подключайтесь, только если доверяете ему.',
      'Суммы видны только в личке. В группе видны проценты. Финансовые значки в /info можно включить в /badges → «За портфель».',
      '',
      'Чтобы удалить один токен, откройте /tokens. Для удаления всех подключений и истории используйте /disconnect. Затем отзовите токены в банке.',
    ].join('\n'),
    keyboard: [[button('Токены', 'page:0'), ...homeRow]],
  },
};
