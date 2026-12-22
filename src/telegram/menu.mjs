import { counts } from './messages.mjs';
import { miniURL } from '../web/mini.mjs';

export const commands = [
  ['start', 'Главное меню'],
  ['connect', 'Подключить счета или добавить токены'],
  ['profit', 'Обновить доходность и тег сейчас'],
  ['status', 'Прибыль, TWR, Modified Dietz и сумма дневных'],
  ['income', 'Купоны и дивиденды'],
  ['badges', 'Зачётка и личные ачивки'],
  ['tokens', 'Заменить или убрать токен'],
  ['help', 'Как подключиться и как считается тег'],
  ['disconnect', 'Отключить все счета и удалить историю'],
].map(([command, description]) => ({ command, description }));

export async function registerMenu(tg, origin, chatId, withNews = false) {
  const extra = withNews ? [{ command: 'news', description: '🦆 Чё по рынку за сутки?' }] : [];
  const scope = { type: 'all_private_chats' };
  await tg('setMyCommands', { scope, commands: [...commands, ...extra] });
  if (chatId)
    await tg('setMyCommands', {
      scope: { type: 'chat', chat_id: chatId },
      commands: [
        { command: 'profit', description: 'Обновить и показать мой TWR за 30 и 365 дней' },
        { command: 'quiz', description: 'Открытый прогноз или квиз по новости' },
        { command: 'top', description: 'Топ прогнозов и квизов' },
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
export const homeRow = [button('Главное меню', 'home')];
export const reports = [button('Моя доходность', 'status'), button('Выплаты', 'income')];
export const manage = [button('Мои токены', 'page:0'), button('Добавить токен', 'add')];
export const guide = [button('Где взять токен?', 'guide')];
export const back = [homeRow];
const achievements = [button('Моя зачётка', 'g:card')];

export function home(data) {
  if (!data || data.removing)
    return {
      icon: '🦆',
      text: [
        'Invest Tags',
        '',
        'Покажу доходность (TWR) рядом с вашим именем в группе. Например, М+2.4% Г+12.7%.',
        'М — последние 30 дней, Г — последние 365 дней. Для админов и владельца вместо тега есть /profit в группе.',
        '',
        'Создайте токен Т‑Инвестиций только для чтения. Можно использовать отдельный токен для каждого счёта.',
        'Вставляйте токены только в мини-приложение. Не отправляйте их в чат.',
      ].join('\n'),
      keyboard: [
        [button('Подключить счета', 'add')],
        guide,
        achievements,
        [button('Как это работает?', 'help')],
      ],
    };
  const n = counts(data);
  const state = data.paused
    ? 'Часть счетов недоступна. Проверьте подключения в разделе «Мои токены».'
    : data.noTag
      ? 'Показать группе свои проценты — /profit в группе.'
      : data.tagPending
        ? 'Повторю обновление тега при следующей проверке.'
        : data.published
          ? 'Ваш тег — ' + data.published
          : 'Тег пока не установлен. Подробнее в разделе «Моя доходность».';
  return {
    icon: '🦆',
    text: [
      'Invest Tags',
      state,
      'Счетов — ' + n.count + ' · Активных токенов — ' + n.tokenCount,
      'Обновление каждые 15 минут или по /profit. В группе видны только проценты.',
    ].join('\n\n'),
    keyboard: [reports, manage, achievements, [button('Помощь', 'help')]],
  };
}

export const guides = {
  help: {
    text: [
      'Как пользоваться ботом',
      '',
      '1. Нажмите «Подключить» или откройте /connect и введите токены в мини-приложении.',
      '2. В /status проверьте, сколько счетов подключено и какой тег видит группа.',
      '3. В /tokens можно добавить, заменить или убрать отдельный токен.',
      '4. В группе /quiz открывает общий вопрос, /top показывает очки. В личке /badges — твоя зачётка. Играть можно без счёта.',
      '',
      'Форма действует 10 минут. Если время вышло, закройте и откройте её снова.',
      'В группе /profit обновит и покажет ваш TWR, даже если вы администратор или владелец. Суммы в рублях видны только в личке по /status.',
    ].join('\n'),
    keyboard: [guide, [button('Как считаем', 'method'), button('Данные и доступ', 'privacy')], homeRow],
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
      [button('Перейти к подключению', 'add')],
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
    keyboard: [reports, homeRow],
  },
  privacy: {
    text: [
      'Доступ к данным',
      '',
      'Токены хранятся зашифрованными. Оператор сервера технически может прочитать их и ваш портфель. Подключайтесь, только если доверяете ему.',
      'Суммы выплат приходят по запросу в личку. Сообщения остаются в Telegram. В группе видны только проценты.',
      '',
      'Чтобы удалить один токен, откройте /tokens. Для удаления всех подключений и истории используйте /disconnect. Затем отзовите токены в банке.',
    ].join('\n'),
    keyboard: [[button('Мои токены', 'page:0')], homeRow],
  },
};
