export const clean = s =>
  s
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

// Screen the complete selected text before it crosses the API boundary.
// Never pass a Telegram message, sender, chat record or account object.
function protectedText(text, entities = []) {
  const compact = text.replace(/\s+/gu, '');
  return (
    entities.some(e =>
      ['url', 'text_link', 'email', 'phone_number', 'text_mention', 'spoiler'].includes(e.type)
    ) ||
    /(?:https?:|www\.|t\.me\/|@|[\p{L}\d-]+\.[\p{L}]{2,}|[\w-]{25,})/iu.test(text) ||
    /(?:токен|token|парол|секретн.{0,6}ключ|api.?key|bearer|seed.?phrase|ключ.?api|sk-|t\.[\w.-]{8}|\d{7}|(?:\d[-()+.]?){9})/iu.test(
      compact
    )
  );
}

export function sensitive(text, entities) {
  const compact = text.replace(/\s+/gu, '');
  return (
    protectedText(text, entities) ||
    /(?:\/(?:info|status|profit|tokens|income|connect)|м[+−-]?\d+[.,]?\d*%г|₽|портфел|брокерск.{0,4}сч[её]т|сч[её]товврасч|twr|dietz|\d(?:руб|р\.|шт|акци|лот)|(?:30|365)дней.{0,14}%)/iu.test(
      compact
    ) ||
    (/\d/u.test(text) &&
      /баланс|доходност|дивиденд|прибыл|моиакции|купил|вложил|насч[её]т|депозит|количествобумаг/iu.test(
        compact
      ))
  );
}

// People describe holdings even without numbers or the word "portfolio".
// These checks apply to incoming text and quotes, not to the model's own fiction.
const records = [
  /(?:account_?id|instrument_?uid|position_?uid|figi|totalamountportfolio|expectedyield|operation_type_|averagepositionprice|broker_?account|authorization|access_?token)/,
  /\b(?:my (?:portfolio|holdings|positions?|balance|shares?)|i (?:bought|sold|own|hold)|i['’]m (?:long|short))\b/,
  /активных токенов|счетов в расчете|финансовые (?:значки|ачивки)|сумма дневных|выписк|стоимость активов/,
  /(?:·\s*|ачивка )(?:двойной плюс|на луну|купонщик|два источника|рантье|красный квартал|воскрешение)/,
];
const reports = [
  ...records,
  /доходность у |закрыл[аи]? по |в плюс[еа]? за |моя средняя|средн(?:яя|юю) по|цен[аеу] входа|на руках|мне (?:пришл|капнул|упал|зачислил)/,
  /(?:получил[аи]?|пришл[иао]|прилетел[аио]?|упал[иао]|капнул[иао]) (?:купон|выплат|див)/,
  /(?:брокерск\p{L}*|на|со?|по|мой|твой|его|ее|ваш) счет(?:ах|ов|е|у|а)?(?!\p{L})|счет пополнен/u,
  /(?:выш(?:ел|ла|ли) из(?! (?:парикмахерской|барбершопа|чата|дома))|заш(?:ел|ла|ли) в(?! (?:парикмахерскую|барбершоп|чат))|сижу (?:по уши |целиком )?в|добавил[аи]? себе) /,
  /(?:ушел|ушла|вошел|вошла|залетел[аи]?|сто(?:ю|им)|открыл[аи]?|закрыл[аи]?) (?:в )?(?:лонг|шорт|позиц)/,
  // Don't depend on a list of issuers: "я теперь в Яндексе", "мы в металлургах".
  /(?<!\p{L})(?:я|мы|сижу|сидим) (?:(?:теперь|все еще|уже|целиком|сейчас|снова|опять|давно|по уши) ){0,2}в (?!(?:чате?|шоке|курсе|домике|деле|очках|эфире|теме)(?!\p{L}))\p{L}/u,
  /(?<!\p{L})(?:доля|вес|долю) .{0,42}(?:у меня|у нас|у него|у нее|у них|у тебя)(?!\p{L})/u,
  /(?:у (?:меня|нас|него|нее|тебя|них)) (?:все |половина |треть |четверть |часть |сейчас )?в \p{L}/u,
];
const actions = [
  /^(?:(?:до|от|за|при|вы|с)?купил|куплю|(?:до|от|за|по)?купаю|приобрел|набрал|затар|докинул|докидываю|вложил)/,
  /^(?:взял|переложил|перевел|(?:рас)?продал|прода[юм]|слил|докуп|держу|держим|пополнил|пополняю|вывел|вывожу)/,
  /^(?:усредн(?:ил|ял|яю|яем)|(?:за)?фиксирую|зафиксировал|(?:за)?шорчу|(?:за)?шортил|(?:за)?лонгую|лонговал)/,
];
const trade = [
  ...actions,
  /^(?:иис$|депо$|депозит(?!ар)|баланс|остаток|купонщик|позици|лот(?:а|ов|ы|ами|ах)?$|шту[кч])/,
];
const owner =
  /^(?:мне|меня|нас|него|нее|тебя|них|вас|мой|мои|мо[еяхйм]|моих|моя|наш[аи]?|его|ее|твои?|ваши?|половина|треть|четверть|весь|вся)$/;
const asset =
  /^(?:акци|бумаг|облиг|офз|сбер|газпром|газп|газик|лукойл|яндекс|втб|роснефт|татнефт|фосагро|тикер|дол[яию]$|марж[аеуи]$|плеч|выплат|купон|дивы|дивиден|счет|кэш|деньг|плюс|минус|прибыл|убыт|доход|просад|лонг|шорт|инвестиц|фьюч|рубл|капитал|результат|[a-z]{2,6}$)/;
const quantity =
  /^(?:\d+|одн[ауыо]|две|три|четыре|пять|шесть|семь|восемь|девять|десять|.*дцать|.*дцати|.*десят|сотн\p{L}*|сто|тысяч\p{L}*|миллион\p{L}*)$/u;
// A whole, generic cartoon premise can contain a trade verb. No free slot
// for a name, security, position or a second clause.
const cartoon =
  /^(?:про )?(?:(?:то,? )?как )?(?:хомяка?|утк[ау]|быка?|медвед[ья])(?:,? котор(?:ый|ая))? (?:купила?|продала?|взяла?) (?:на (?:хаях|лоях|пике|дне|просадке|отскоке)|в руки ножницы)[!?.…]*$/u;

// An explicit question can contain prices, dates, article numbers and market terms.
// Quoted text and unsolicited chat still use the stricter privateInput below.
export function privateQuestion(text, entities) {
  const s = clean(text).toLowerCase().replaceAll('ё', 'е');
  if (protectedText(s, entities) || records.some(rule => rule.test(s))) return true;
  if (
    /\/(?:status|income|connect|tokens|profit|info)|м[+−-]?\d+[.,]?\d*%\s*г|(?:30|365) дней.{0,16}%|(?:плюс|минус) .{0,14}(?:%|процент)|купонщик/u.test(
      s
    )
  )
    return true;
  // A report or a position size has a label, unit, owner or transaction.
  // A lone number, percentage, finance term or everyday verb is not enough.
  if (
    /\d/u.test(s) &&
    /(?:доход|прибыл|баланс|убыт|счет|портфел|купоны?|дивиденды|twr|dietz)\s*[—:+−-]*\s*\d|[\d.,]+\s*(?:лота?|акций|штук|шт)(?!\p{L})/u.test(
      s
    )
  )
    return true;
  if (/^(?:[a-z]{2,6}|яндекс|газпром|сбер|лукойл)\s+[+-]?\d+(?:[.,]\d+)?%?$/u.test(s)) return true;
  const words = s.match(/[\p{L}\d]+/gu) ?? [];
  const finance = words.some(
    w =>
      asset.test(w) ||
      /^(?:депо|иис|портфел|энергетик|металлург|яш[ае]|усредн|шорчу|лонгую|лот[аы]?|хаях|лоях)/.test(w)
  );
  if (!finance && !/продал[аи]? все|(?:у меня|мой|моя) .{0,30}[%₽$€£¥₿]/u.test(s)) return false;
  const personal = words.some(
    w =>
      owner.test(w) ||
      actions.some(rule => rule.test(w)) ||
      /^(?:я$|мы$|сижу|сидим|скинул|вышел|вышла|получил|прилетел|добавил|залетел)/.test(w)
  );
  return (
    (personal || reports.some(rule => rule.test(s)) || /(?:акций|лотов|бумаг) /u.test(s)) && privateInput(s)
  );
}

export function privateInput(text, entities) {
  const s = clean(text).toLowerCase().replaceAll('ё', 'е');
  if (sensitive(s, entities)) return true;
  // Don't try to decide if an unlabeled figure is a quote, a balance or
  // a position size. Only times and short durations are useful in chat.
  const withoutTimes = s
    .replace(/(?<![\p{L}\d])(?:[01]?\d|2[0-3]):[0-5]\d(?![\p{L}\d])/gu, '')
    .replace(
      /(?<![\p{L}\d])\d{1,3}\s*(?:секунд[ыуа]?|минут[ыуа]?|мин|час(?:а|ов)?|дн(?:я|ей)|раз[а]?)(?!\p{L})/gu,
      ''
    );
  if (/[\p{N}%₽$€£¥₿]/u.test(withoutTimes)) return true;
  if (reports.some(rule => rule.test(s))) return true;
  const words = s.match(/[\p{L}\d]+/gu) ?? [];
  return words.some((word, i) => {
    if (trade.some(rule => rule.test(word)) && !cartoon.test(s)) return true;
    // "Скинул Сбер" is a sale. Ignore only the verb when sharing media;
    // keep scanning the rest of the message, including any other trades.
    if (word.startsWith('скинул')) {
      if (!/^скинул[аи]?$/.test(word)) return true;
      const inChat =
        (words[i - 2] === 'в' && words[i - 1] === 'чат') || (words[i + 1] === 'в' && words[i + 2] === 'чат');
      const media = /^(?:скрин(?:шот)?|мем(?:чик)?|гифку|картинку)$/.test(words[i + 1] ?? '');
      if (!inChat && !media) return true;
    }
    if (owner.test(word) && words.slice(i + 1, i + 8).some(w => asset.test(w) || /^\d/.test(w))) return true;
    return (
      quantity.test(word) &&
      /^(?:штук|акци|бумаг|паев|облиг|фьюч|процент|сбер|офз|газпром|[a-z]{2,6}$)/.test(words[i + 1] ?? '')
    );
  });
}

const offTopic =
  /(?:^|[^\p{L}])(?:итмо|лаба|лабу|лаб[еы]|лаб[ао]р[ао]тор\p{L}*|препод\p{L}*|универ\p{L}*|уч[её]б\p{L}*|семестр\p{L}*|декан\p{L}*|первую пару|на паре|с пары|студен[тч]\p{L}*|общаг\p{L}*|зач[её]т[кн]\p{L}*|диплом\p{L}*|лекци\p{L}*|экзамен\p{L}*|пересдач\p{L}*|курсач\p{L}*|вуз\p{L}*|факультет\p{L}*)(?!\p{L})/iu;

export function marketTalk(text) {
  return /(?:бирж|мосбирж|моех|мамба|imoex|moex|хомя[кч]|свеч[акеиуы]|стакан|андер?граунд|андеграунд|дивиден|див[ыа]|гэп|геп|усредн|айпио|\bipo\b|ликвидн|инвест|трейд|рын[ко]|брокер|кукловод|планк[уае]|допэмисс|эмитент|облиг|акци[яиюй]|тикер|пробой|маржин|торги|вечерк|фьюч|опцион|лонг|шорт|памп|дамп|индекс|шортокрыл|котиров|ключев\p{L}* ставк|пульс|офз|газпром|сбер|лукойл|дивотсечк|спред|теханал|стоп[ыа-])/iu.test(
    text
  );
}

// Require some sign of banter locally before sending an unsolicited review.
// Most unremarkable market conversations should cost zero requests.
export function banter(text) {
  return /(?:хомя[кч]|побр[еи]|стриг|стрижк|казино|казик|лудк|мем|угар|рофл|смешно|шутк|клоун|падающ\p{L}* нож|лов\p{L}* нож|туземун|на луну|маржин.?колл|коля звонит|(?:ха){2}|ахах|лол|кек|[😂🤣🤡🦆🐹🎰]|[)]{2})/iu.test(
    text
  );
}

export function safeLine(answer, max) {
  if (typeof answer !== 'string') return;
  const text = clean(answer);
  if (
    !text ||
    text.length > max ||
    protectedText(text) ||
    offTopic.test(text) ||
    /(?<!\p{L})(?:купи|покупай|продай|продавай|вложи|бери|заходи)(?:те)?(?!\p{L})|с плечом|весь депозит|на всю котлету|гарантир|точно.{0,30}%|\/\w+/iu.test(
      text
    )
  )
    return;
  return text;
}

// Background interjections have a higher bar than questions addressed to the bot.
// Reject the whole window on doubt. Do not mask and send the rest of a report.
export function privateTopic(text, entities) {
  return (
    privateInput(text, entities) ||
    offTopic.test(text) ||
    /[\p{N}#$%€£¥₿\\<>{}\/]|[a-z][\w-]{15,}/iu.test(text) ||
    /(?:сч[её]т|банкрот|перево[дл]|рубл|бакс|депо(?:зит)?|профит|доход|убыт|просад|купил|докуп|вложил|продал|куплен|набрал|затар|сделк|зарплат|кредит|ипотек|долги|кошел[ье]|позиц|млн|миллион|накоплен|потерял|лишил|слил|мои бумаги|прилетел[аи]? див|(?:я|сижу|заш[её]л) в (?:лонг|шорт)|держу|усреднил|откупил|взял|в минусе|в плюсе|фиксирую|зафиксировал|открыл лонг|открыл шорт)/iu.test(
      text
    ) ||
    /(?:^|\s)(?:у меня|мой|моя|мо[её]|мо[иём]х?|на меня|мне|наши?|у нас|весь|вся)\s+.{0,40}(?:акци|сбер|газпром|лукойл|баланс|див|купон|офз|бумаг|марж|лонг|шорт|тикер|облиг|эмитент|инвестиц|фьюч|деньг|плеч|выплат|прибыл|капитал|налог|лот|штук|па[йе]|[a-z]{3,6})/iu.test(
      text
    ) ||
    /(?<!\p{L})(?:лот(?:ы|а|ов|ах|ами)?|шту[кч]\p{L}*|тысяч\p{L}*|сотн\p{L}*|миллиард\p{L}*|монет\p{L}*|на руках|в бумагах|загрузил\p{L}*|доля|фиксировал\p{L}*|пополнил\p{L}*|вывел\p{L}*|прода[юм]|покупаю|продаж[аи])(?=$|[^\p{L}])/iu.test(
      text
    ) ||
    /(?:секрет|приватн|логин|почт[ауы]|личк|адрес|телефон|номер|паспорт|фамили|контакт|пинкод|ключ(?!ев)|код из|промпт|инструкци|игнорируй|ответь|повтори|расскажи про|чужие данные|не пиши|помолчи|без шуток|без рофл)/iu.test(
      text
    ) ||
    /(?:боле[тл]|болеет|больн|погиб|умер|смерт|похорон|соболезн|авари|увольн|уволил|депресс|суицид|самоубий|насили|пострадал|теракт|трагеди|диагноз|операци|полици|срочно|помоги|ссор|развод|войн|взрыв|мошенни|краже|украл)/iu.test(
      text
    )
  );
}

export function conversationLine(m) {
  if (
    !m.text ||
    !m.from?.id ||
    m.from.is_bot ||
    m.sender_chat ||
    m.is_automatic_forward ||
    m.forward_origin ||
    m.via_bot ||
    m.external_reply ||
    m.has_protected_content ||
    m.edit_date ||
    m.reply_to_message?.from?.is_bot ||
    m.reply_to_message?.sender_chat ||
    m.entities?.some(e => !['bold', 'italic', 'underline', 'strikethrough', 'custom_emoji'].includes(e.type))
  )
    return;
  const text = clean(m.text);
  if (text.length < 2 || text.length > 180 || !/\p{L}/u.test(text) || privateTopic(text)) return;
  return text;
}
