import { counts } from './messages.mjs';
import { miniURL } from '../web/mini.mjs';

export const commands = [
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

export async function registerMenu(tg, origin, chatId, withNews = false) {
  const extra = withNews ? [{ command: 'news', description: '🦆 Новости за сутки' }] : [];
  const scope = { type: 'all_private_chats' };
  await tg('setMyCommands', { scope, commands: [...commands, ...extra] });
  if (chatId)
    await tg('setMyCommands', {
      scope: { type: 'chat', chat_id: chatId },
      commands: [
        { command: 'info', description: 'Моя доходность и игровые ачивки' },
        { command: 'profit', description: 'Обновить и показать доходность' },
        { command: 'quiz', description: '🔮 Прогноз' },
        { command: 'top', description: '🏆 Рейтинг' },
        ...extra,
      ],
    });
  try {
    await tg('setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Подключить', web_app: { url: miniURL(origin) } },
    });
  } catch (e) {
    if (e.status !== 400) throw e;
    await tg('setChatMenuButton', { menu_button: { type: 'commands' } });
    console.warn('Telegram отклонил адрес мини-приложения. Проверьте DOMAIN и HTTPS.');
  }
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
