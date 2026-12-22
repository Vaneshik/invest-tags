import { randomInt } from 'node:crypto';

const clock = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Moscow',
});
const escape = s =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// The punchlines are local. Never ask the model to invent market facts for a joke.
const topics = [
  [
    /суд |банкрот|процедур.{0,6}наблюдени/i,
    '⚖️',
    'Заседание перенесли. Мне бы так защиту лабы.',
    'Ваша честь, на моём компьютере всё работало.',
  ],
  [
    /дефолт|наблюдени|санаци|реструктуризац|моратор|замороз|отложен/i,
    '🧯',
    'ВТ, у кого лаба по антикризисному управлению? Тут заказчик пришёл.',
    'Я тоже так дедлайны переношу. Только у меня это называется «по уважительной причине».',
  ],
  [
    /дивиденд|купон|реестр акционер/i,
    '💸',
    'Я уже потратил дивы. Осталось дождаться решения совета директоров.',
    'Пассивный доход. Активно обновляю приложение каждые пять минут.',
  ],
  [
    /ставк|инфляц|цб рф|банк россии/i,
    '🏦',
    'Ключевая ставка у меня одна. Что препод не откроет последний коммит.',
    'Инфляцию меряю по цене шавухи у Кронвы. Данные расходятся.',
  ],
  [
    /прибыл|выручк|отч[её]т|мсфо|рсбу|ebitda/i,
    '🧾',
    'У компании есть отчёт. У меня до защиты лабы 15 минут и пустой README.',
    'Красивые цифры. Жаль, что это не мой /profit.',
  ],
  [
    /прода[жтлс]|покупк|сделк|приобр|поглощен|слияни/i,
    '🤝',
    'Акт приёма-передачи пакетов. Я свой из «Пятёрочки» тоже принёс.',
    'У них сделка века. У меня заявка на один лот висит со вторника.',
  ],
  [
    /нефт|brent|опек|газов|газпром/i,
    '🛢',
    'Мой главный сырьевой актив на сессии — банка энергетика.',
    'Баррель в общагу не влез. Пришлось оставить в избранном.',
  ],
  [
    /приостанов|остановк.{0,12}торг|санкци|ограничен/i,
    '🚧',
    'Рынок тоже иногда ставит «не беспокоить».',
    'Торги можно приостановить, а сессию почему-то нет.',
  ],
  [
    /доллар|юан|валют|курс рубл/i,
    '💱',
    'Самый дорогой курс всё ещё тот, с которого меня чуть не отчислили.',
    'Валюта ВТ — закрытые лабы. Ликвидность к сессии нулевая.',
  ],
  [
    /росли|вырос|подорожа|поднял/i,
    '📈',
    'Закон ВТ. Рост начинается через минуту после моего выхода.',
    'Увидел зелёный. Проверил дважды. Это индикатор Wi-Fi.',
  ],
  [
    /упал|падени|снизил|подешев/i,
    '📉',
    'Просадка временная. Скрин из чата — навсегда.',
    'Матан обещал, что минус на минус даст плюс. В приложении пока баг.',
  ],
  [
    /.*/,
    '🗞',
    'Разобрался в новости. Теперь бы разобраться, зачем я вчера открыл терминал.',
    'Положил в избранное. Там уже 47 статей и методичка за первый курс.',
    'Пока я читал мелкий шрифт, чат уже успел трижды сменить стратегию.',
  ],
];

const topic = title => topics.find(([pattern]) => pattern.test(title));
function shortTitle(title, limit) {
  const [main, sub] = title.split(' // ');
  const text = sub && main.length < 36 && sub.length > main.length ? sub : main;
  if (text.length <= limit) return text;
  return (
    text
      .slice(0, limit - 1)
      .replace(/[\uD800-\uDBFF]$/, '')
      .replace(/\s+\S*$/, '')
      .replace(/\s+(?:в|по|при|из|на|для|до|с|и|к|за|о)$/i, '')
      .replace(/[,.:;—-]+$/, '') + '…'
  );
}

export function newsView({ items, asOf }, expanded = false) {
  const lines = ['🦆 <b>Чё по рынку?</b>  ·  12 ч  ·  ' + clock.format(asOf) + ' МСК'];
  for (const { title, url, source, time, why } of items) {
    const [, icon] = topic(title);
    const headline = expanded ? title : shortTitle(title, 104);
    const story = [icon + ' <a href="' + escape(url) + '"><b>' + escape(headline) + '</b></a>'];
    if (expanded) {
      if (why) story.push(escape(why));
      story.push('<i>' + escape(source) + ' · ' + clock.format(time) + '</i>');
    }
    lines.push(story.join('\n'));
  }
  if (!items.length) lines.push('Важного не нашлось. Утка ушла сдавать лабы.');
  if (expanded && items.some(i => i.why)) lines.push('<i>Пояснения от Luna</i>');
  const view = {
    text: lines.join('\n\n'),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  };
  if (items.length)
    view.reply_markup = {
      inline_keyboard: [
        [
          expanded
            ? { text: '🤏 Короче', callback_data: 'news:short' }
            : { text: '🔎 Подробнее', callback_data: 'news:full' },
          { text: '🎰 Крутить', callback_data: 'news:spin' },
        ],
      ],
    };
  return view;
}

const jackpot = 'Джекпот! Лаба зачтена автоматом. Преподу пока не говори.';
export function spin(items, last, roll = randomInt) {
  const options = items
    .flatMap(({ title }) => {
      const [, icon, ...jokes] = topic(title);
      return jokes.map(joke => ({ icon, title, joke }));
    })
    .filter(x => x.joke !== last);
  const pick = options[roll(options.length)];
  const win = last !== jackpot && roll(12) === 0;
  const { title, icon } = pick;
  const joke = win ? jackpot : pick.joke;
  const slots = win ? '🎰  🦆  🦆  🦆\n\n' : '🎰  ' + icon + '  🦆  ' + icon + '\n\n';
  return {
    joke,
    text: slots + shortTitle(title, Math.min(80, 198 - slots.length - joke.length)) + '\n\n' + joke,
  };
}

// Bind callbacks to a specific sent message. No feed refresh or new API charge on a tap.
export function newsControls(tg, chatId) {
  const sent = new Map();
  function remember(message, issue) {
    if (!message?.message_id || !issue.items.length) return;
    if (sent.size >= 256) sent.delete(sent.keys().next().value);
    sent.set(message.chat.id + ':' + message.message_id, { issue, expanded: false });
  }
  async function handle(query) {
    const { message, from, data } = query;
    const chat = message?.chat;
    const answer = (text, show_alert = false) =>
      tg('answerCallbackQuery', { callback_query_id: query.id, text, show_alert });
    if (!from?.id || from.is_bot || !chat) return;
    if (chat.type === 'private' ? chat.id !== from.id : String(chat.id) !== chatId) return;
    const entry = sent.get(chat.id + ':' + message.message_id);
    if (!entry || Date.now() - entry.issue.asOf >= 12 * 3600000)
      return answer('Выпуск устарел. Вызови /news ещё раз.');
    if (data === 'news:spin') {
      const { joke, text } = spin(entry.issue.items, entry.last);
      entry.last = joke;
      return answer(text, true);
    }
    const expanded = data === 'news:full';
    if ((!expanded && data !== 'news:short') || entry.busy || expanded === entry.expanded) return answer();
    entry.busy = true;
    try {
      await answer();
      await tg('editMessageText', {
        chat_id: chat.id,
        message_id: message.message_id,
        ...newsView(entry.issue, expanded),
      });
      entry.expanded = expanded;
    } finally {
      entry.busy = false;
    }
  }
  return { remember, handle };
}
