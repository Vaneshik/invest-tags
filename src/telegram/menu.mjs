import { counts } from './messages.mjs';

const quizDescription = '🔮 Прогноз на 15 минут';

export const commands = [
  ['info', 'Мой профиль · доходность и ачивки'],
  ['quiz', quizDescription],
  ['top', '🏆 Топ прогнозов'],
  ['badges', 'Ачивки и как их получить'],
  ['start', 'Главное меню'],
  ['profit', 'Обновить доходность'],
  ['status', 'Доходность и прибыль'],
  ['income', 'Купоны и дивиденды'],
  ['connect', 'Подключить счета'],
  ['tokens', 'Управление токенами'],
  ['help', 'Помощь'],
  ['disconnect', 'Отключить все счета и удалить историю'],
].map(([command, description]) => ({ command, description }));

export async function registerMenu(tg, chatId, withNews = false, withLuna = false) {
  const extra = withNews ? [{ command: 'news', description: '🦆 Новости за сутки' }] : [];
  const menus = [{ scope: { type: 'all_private_chats' }, commands: [...commands, ...extra] }];
  if (chatId)
    menus.push({
      scope: { type: 'chat', chat_id: chatId },
      commands: [
        { command: 'info', description: 'Показать группе мои проценты и ачивки' },
        { command: 'profit', description: 'Обновить и показать группе мои проценты' },
        { command: 'quiz', description: quizDescription },
        { command: 'top', description: '🏆 Топ прогнозов' },
        { command: 'badges', description: 'Ачивки и условия' },
        ...extra,
        ...(withLuna ? [{ command: 'hamster', description: '🐹 Хомяк · вопрос, мем или гадание' }] : []),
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
export const gameRow = [button('Топ', 'g:top:all:0'), button('Ачивки', 'g:card')];
export const connectButton = button('Подключить счета', 'add');

export function gameLinks(username) {
  const url = 'https://t.me/' + username + '?start=';
  return [
    { text: 'Топ', url: url + 'top' },
    { text: 'Мои ачивки', url: url + 'badges' },
  ];
}

export function home(data) {
  const game = '/quiz — прогноз на 15 минут';
  if (!data || data.removing)
    return {
      icon: '🦆',
      text: [
        'VT GAMBLING',
        game + '. Играй в группе без брокерского счёта.',
        '',
        'Для тега с доходностью подключи Т‑Инвестиции. Токен «Только чтение» вводи в мини-приложении.',
      ].join('\n'),
      keyboard: [gameRow, [connectButton, button('Помощь', 'help')]],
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
    text: [
      'VT GAMBLING · /info',
      game,
      '',
      state,
      'Счетов — ' + n.count + ' · токенов — ' + n.tokenCount,
    ].join('\n'),
    keyboard: [gameRow, [reports[0], button('Токены', 'page:0')]],
  };
}

export function help(withLuna, withNews) {
  return {
    text: [
      '/quiz — прогноз в группе на 15 минут',
      '/top — рейтинг прогнозов',
      '/badges — ачивки и условия',
      '/info — мой профиль',
      ...(withNews ? ['/news — новости рынка за сутки'] : []),
      ...(withLuna
        ? [
            'В группе /hamster — гадание. «Хомяк, …» — вопрос. В ИИ уйдут вопрос и одно сообщение, на которое ты ответил. Выделишь цитату — уйдёт только она.',
            '«Хомячок, мем» — картинка по реплаю. Для автошуток в OpenAI могут уйти 4 реплики. Проверка — /hamster режим. Пауза — «Хомяк, тише».',
          ]
        : []),
      '',
      'Портфель',
      '/profit — обновить проценты и тег',
      '/status — прибыль в рублях · /income — выплаты',
      '/connect — подключить счета',
      '/tokens — заменить или убрать токен',
      '/disconnect — удалить все счета и историю',
    ].join('\n'),
    keyboard: [guide, [button('Расчёт', 'method'), button('Доступ', 'privacy'), ...homeRow]],
  };
}

export const guides = {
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
      'Суммы видны только в личке. В группе видны проценты. Показ ачивок за портфель настраивается в личном /info.',
      'Если включён Хомяк, в OpenAI могут уйти вопрос с реплаем или четыре реплики для автошутки. Данные счетов из базы бот туда не подставляет. Не пиши в чате суммы, сделки и токены.',
      '',
      'Чтобы удалить один токен, откройте /tokens. Для удаления всех подключений и истории используйте /disconnect. Затем отзовите токены в банке.',
    ].join('\n'),
    keyboard: [[button('Токены', 'page:0'), ...homeRow]],
  },
};
