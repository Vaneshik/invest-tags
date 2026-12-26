export const clean = s =>
  s
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

// Screen the complete selected text before it crosses the API boundary.
// Never pass a Telegram message, sender, chat record or account object.
export function sensitive(text, entities = []) {
  const compact = text.replace(/\s+/gu, '');
  return (
    entities.some(e =>
      ['url', 'text_link', 'email', 'phone_number', 'text_mention', 'spoiler'].includes(e.type)
    ) ||
    /(?:https?:|www\.|t\.me\/|@|[\p{L}\d-]+\.[\p{L}]{2,}|[\w-]{25,})/iu.test(text) ||
    /(?:токен|token|парол|секретн.{0,6}ключ|api.?key|bearer|seed.?phrase|ключ.?api|sk-|t\.[\w.-]{8}|\d{7}|(?:\d[-()+.]?){9})/iu.test(
      compact
    ) ||
    /(?:\/(?:info|status|profit|tokens|income|connect)|м[+−-]?\d+[.,]?\d*%г|₽|портфел|брокерск.{0,4}сч[её]т|сч[её]товврасч|twr|dietz|\d(?:руб|р\.|шт|акци|лот)|(?:30|365)дней.{0,14}%)/iu.test(
      compact
    ) ||
    (/\d/u.test(text) &&
      /баланс|доходност|дивиденд|прибыл|моиакции|купил|вложил|насч[её]т|депозит|количествобумаг/iu.test(
        compact
      ))
  );
}

const offTopic =
  /(?:^|[^\p{L}])(?:итмо|лаба|лабу|лаб[еы]|лаб[ао]р[ао]тор\p{L}*|препод\p{L}*|универ\p{L}*|уч[её]б\p{L}*|семестр\p{L}*|декан\p{L}*|первую пару|на паре|с пары|студен[тч]\p{L}*|общаг\p{L}*|зач[её]т[кн]\p{L}*|диплом\p{L}*|лекци\p{L}*|экзамен\p{L}*|пересдач\p{L}*|курсач\p{L}*|вуз\p{L}*|факультет\p{L}*)(?!\p{L})/iu;

export function marketTalk(text) {
  return /(?:бирж|мосбирж|моех|мамба|imoex|moex|хомя[кч]|свеч[акеиуы]|стакан|андер?граунд|андеграунд|дивиден|див[ыа]|гэп|геп|усредн|айпио|\bipo\b|ликвидн|инвест|трейд|рын[ко]|брокер|кукловод|планк[уае]|допэмисс|эмитент|облиг|акци[яиюй]|тикер|пробой|маржин|торги|вечерк|фьюч|опцион|лонг|шорт|памп|дамп|индекс|шортокрыл|котиров|ключев\p{L}* ставк|пульс|офз|газпром|сбер|лукойл|дивотсечк|спред|теханал|стоп[ыа-])/iu.test(
    text
  );
}

export function safeLine(answer, max) {
  if (typeof answer !== 'string') return;
  const text = clean(answer);
  if (
    !text ||
    text.length > max ||
    sensitive(text) ||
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
    sensitive(text, entities) ||
    offTopic.test(text) ||
    /[\p{N}#$%€£¥₿\\<>{}\/]|[a-z][\w-]{15,}/iu.test(text) ||
    /(?:сч[её]т|банкрот|перево[дл]|рубл|бакс|депо(?:зит)?|профит|доход|убыт|просад|купил|докуп|вложил|продал|куплен|набрал|затар|сделк|зарплат|кредит|ипотек|долги|кошел[ье]|позиц|млн|миллион|накоплен|потерял|лишил|слил|мои бумаги|вышел из|заш[её]л в|прилетел[аи]? див|(?:я|сижу|заш[её]л) в (?:лонг|шорт)|держу|усреднил|откупил|взял|в минусе|в плюсе|фиксирую|зафиксировал|открыл лонг|открыл шорт)/iu.test(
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
