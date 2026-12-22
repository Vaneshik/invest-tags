// Only website feeds. Keep the source name and destination bound together.
const publishers = new Map(
  [
    ['moex moex-list moex-risk', 'Мосбиржа', 'moex.com'],
    ['cbr cbr-news cbr-board cbr-securities cbr-issuers', 'ЦБ', 'cbr.ru'],
    ['minfin-news minfin-docs', 'Минфин', 'minfin.gov.ru'],
    ['economy-ru', 'Минэкономразвития', 'economy.gov.ru'],
    ['nsd-news', 'НРД', 'nsd.ru'],
    ['cbonds-news', 'Cbonds', 'cbonds.ru'],
    ['banki', 'Банки.ру', 'banki.ru'],
    ['bfm', 'Business FM', 'bfm.ru'],
    ['rosneft-news', 'Роснефть', 'rosneft.ru'],
    ['novatek-ir', 'НОВАТЭК', 'novatek.ru'],
    ['lukoil-ir', 'ЛУКОЙЛ', 'lukoil.ru'],
    ['phosagro-ir', 'ФосАгро', 'phosagro.ru'],
    ['yandex-ir', 'Яндекс', 'yandex.ru'],
    ['mmk-ir', 'ММК', 'mmk.ru'],
    ['mosenergo-ir', 'Мосэнерго', 'mosenergo.ru'],
    ['rtkm-ir', 'Ростелеком', 'rt.ru'],
    ['tmk-ir', 'ТМК', 'tmk-group.ru'],
    ['rosstat', 'Росстат', 'rosstat.gov.ru'],
    ['akm-disclosure', 'АК&М', 'disclosure.ru'],
    ['smart-disclosure smart-news', 'Smart-Lab', 'smart-lab.ru'],
    ['finam', 'Финам', 'finam.ru'],
    ['fm-urgent', 'Финмаркет', 'finmarket.ru'],
    ['interfax', 'Интерфакс', 'interfax.ru'],
    ['rbc', 'РБК', 'rbc.ru'],
    ['tass', 'ТАСС', 'tass.ru'],
    ['prime', 'ПРАЙМ', '1prime.ru'],
    ['kommersant-fin kommersant-business kommersant-econ', 'Коммерсантъ', 'kommersant.ru'],
    ['vedomosti', 'Ведомости', 'vedomosti.ru'],
    ['frank', 'Frank Media', 'frankmedia.ru'],
  ].flatMap(([sources, name, domain]) => sources.split(' ').map(key => [key, { name, domain }]))
);

const hour = 3600000;
const categories = [
  [
    'Долг',
    /санаци[ияюе]|банкротств|реструктуризац.{0,25}(долг|займ|облигац)|(?:моратори|замороз|приостанов|отлож).{0,30}(?:выплат|платеж|погаш|долг)|(?:выплат|погашени).{0,45}(?:отложен|приостанов|заморо)|дефолт.{0,25}(облигац|бондам)/,
    121,
  ],
  ['Торги', /(?:приостанов|возобнов|прекращ|останов).{0,30}торг|делистинг|дефолт.{0,30}облигац/, 100],
  ['Ставка', /ключев.{1,4} ставк|ставк.{1,12}(?:ЦБ|Банк[а ] России)/i, 95],
  ['Дивиденды', /дивиденд/, 85],
  ['Капитал', /допэмисс|дополнительн.{1,5} эмисси|обратн.{1,5} выкуп|байбэк|buyback|оферт.{1,20}акци/, 85],
  [
    'Отчётность',
    /чист.{1,5} прибыл|чист.{1,5} убыт|мсфо|рсбу|выручк|ebitda|свободн.{1,5} денежн.{1,5} поток/,
    78,
  ],
  ['Санкции', /санкци|эмбарго|потолок цен на нефть/, 78],
  ['Экономика', /инфляци|аукцион.{0,10}офз|дефицит бюджета|ндпи|ввп россии/, 74],
  [
    'Сделки',
    /поглощени|слияни|продал[аи]? .{0,20}(?:%|дол)|приобрел[аи]? .{0,20}(?:%|дол)|редомицил|инвестпрограмм/,
    72,
  ],
  ['Нефть', /brent|опек\+|экспорт.{1,15}нефти|добыч.{1,12}нефти/, 62],
  ['Рынок', /индекс мосбиржи|курс рубля|юан.{1,10}рубл/, 58],
];

function article(row, now) {
  const pub = publishers.get(row?.source);
  const time = Date.parse(row?.published);
  if (!pub || !Number.isFinite(time) || time > now || now - time > 24 * hour) return;
  if (
    typeof row.title !== 'string' ||
    row.title.length > 240 ||
    typeof row.url !== 'string' ||
    row.url.length > 600
  )
    return;
  if (!URL.canParse(row.url)) return;
  const url = new URL(row.url);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    (url.hostname !== pub.domain && !url.hostname.endsWith('.' + pub.domain))
  )
    return;
  const title = row.title
    .replace(/^[^\p{L}\d«"“]+/u, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    !title ||
    /[\p{C}<>@]|:\/\/|www\.|sk-|bearer|промокод|розыгрыш|подписывай|игнорируй|инструкци[юи]|как заработать/iu.test(
      title
    )
  )
    return;
  return { title, url: url.href, source: pub.name, time };
}

export function validateFeed(feed, now) {
  if (
    !Number.isSafeInteger(feed?.asOf) ||
    feed.asOf > now + 60000 ||
    now - feed.asOf > 15 * 60000 ||
    !Array.isArray(feed.items) ||
    feed.items.length > 5000
  )
    throw new Error('Invalid news feed');
}

export const titleKey = title =>
  title
    .replace(/^[^\p{L}\d]+/u, '')
    .toLowerCase()
    .replaceAll('ё', 'е');

export function headlines(feed, now) {
  validateFeed(feed, now);
  const unique = new Map();
  for (const row of feed.items) {
    const item = article(row, now);
    if (!item) continue;
    const key = titleKey(item.title);
    if (!unique.has(key) || unique.get(key).time < item.time) unique.set(key, item);
  }
  return [...unique.values()];
}

// Only the offline fallback uses a topic dictionary.
function candidate(row, now) {
  const item = article(row, now);
  if (!item) return;
  const { title, time } = item;
  const text = title.toLowerCase().replaceAll('ё', 'е');
  const category = categories.find(([, pattern]) => pattern.test(text));
  if (!category) return;
  const [topic, , weight] = category;
  const codes = Array.isArray(row.tickers)
    ? row.tickers.filter(t => typeof t === 'string' && /^[A-Z][A-Z0-9]{0,5}$/.test(t)).slice(0, 3)
    : [];
  const official = /^(moex|cbr|minfin|rosstat|akm-|smart-disclosure|nsd-|economy-ru|rosneft-news)|-ir$/.test(
    row.source
  );
  const local =
    /росси|(?:^| )рф(?![а-я])|рубл|руб\.|мосбирж|банк россии|цб рф|офз|ндпи|млрд руб|млн руб/.test(text);
  const issuer =
    local ||
    /акционер|на акцию|эмитент|совет директор/.test(text) ||
    (codes.length && !/сша|nasdaq|s&p 500|американск|еврозон|индии|кита[ея]|евросоюз|европейск/.test(text));
  const debt = topic === 'Долг' && /облигац|бондам|застройщик|девелопер|кредитор|эмитент|ипотек/.test(text);
  if (!official && !issuer && !debt && !['Нефть', 'Рынок'].includes(topic)) return;
  if (
    topic === 'Долг' &&
    ((!codes.length && !debt) || /физлиц|граждан|банкротств.{0,8}россиян|интервью|злоупотреблен/.test(text))
  )
    return;
  if (
    ['Санкции', 'Экономика', 'Ставка'].includes(topic) &&
    !official &&
    !local &&
    !/ключев.{1,5}ставк/.test(text)
  )
    return;
  if (
    topic === 'Санкции' &&
    !/ввел|ввод|внесл|включил|пакет|отменил|снял|расширил|запретил|нефт|банк|торг|экспорт|импорт/.test(text)
  )
    return;
  if (
    topic === 'Ставка' &&
    !official &&
    !/(цб|банк россии|регулятор).{0,35}(сохранил|повысил|снизил|поднял|оставил|решил)/.test(text)
  )
    return;
  if (
    topic === 'Торги' &&
    !codes.length &&
    /^о (приостановке|возобновлении|прекращении) торгов ценными бумагами$/.test(text)
  )
    return;
  if (topic === 'Рынок' && !/(?:^|[^\d.,])(?:[2-9]|\d{2,})(?:[,.]\d+)?%|максимум|минимум|впервые/.test(text))
    return;
  if (
    topic === 'Нефть' &&
    !/впервые|опек|экспорт|добыч|максимум|минимум|(?:^|[^\d.,])(?:[3-9]|\d{2,})(?:[,.]\d+)?%/.test(text)
  )
    return;
  const opinion =
    /аналитик|эксперт|не исключ|прогноз|ожидают|допускают|может|предрек|предсказ|приблизится|рассказали, когда/.test(
      text
    );
  const reaction = /^акции.{1,50}(упали|выросли|теряют|опустил|подешев)/.test(text);
  const score =
    weight +
    (official ? 18 : 0) +
    (codes.length ? 6 : 0) +
    (/\d(?:[.,]\d+)?\s*(%|руб|млн|млрд|трлн)/.test(text) ? 7 : 0) -
    (/анонсировал|предложил|разработал|готовит мер/.test(text) ? 25 : 0) +
    (/утвердил|рекомендовал|принял решени|сохранил|повысил|снизил/.test(text) ? 10 : 0) -
    (opinion ? 32 : 0) -
    (reaction ? 10 : 0) -
    (row.source === 'smart-news' ? 10 : 0) -
    (now - time) / hour;
  if (score < 55) return;
  return { ...item, topic, codes, score };
}

function sameStory(a, b) {
  if (a.url === b.url || a.title === b.title) return true;
  if (a.topic !== b.topic) return false;
  if (a.codes.some(t => b.codes.includes(t) && t !== 'MOEX')) {
    // A resumption is an update to a halt, not a second report of it.
    if (a.topic === 'Торги' && /возобнов/i.test(a.title) !== /возобнов/i.test(b.title)) return false;
    return true;
  }
  if (a.topic === 'Долг') {
    // Match a quoted issuer to an unquoted spelling in a second headline.
    const issuer = title =>
      title
        .toLowerCase()
        .replaceAll('ё', 'е')
        .match(/(?:«|гк |пао )([а-яa-z]{5,})/i)?.[1];
    const mentions = (x, y) => {
      const company = issuer(x.title);
      return company && y.title.toLowerCase().replaceAll('ё', 'е').includes(company.slice(0, 6));
    };
    if (mentions(a, b) || mentions(b, a)) return true;
  }
  const words = s =>
    new Set(
      s
        .toLowerCase()
        .match(/[а-яёa-z]{4,}/g)
        ?.map(w => w.slice(0, 5))
    );
  const x = words(a.title),
    y = words(b.title);
  const overlap = [...x].filter(w => y.has(w)).length;
  return overlap >= 3 && overlap >= 0.65 * Math.min(x.size, y.size);
}

export function shortlist(feed, now) {
  validateFeed(feed, now);
  const ranked = feed.items
    .map(r => candidate(r, now))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || b.time - a.time);
  const result = [];
  for (const item of ranked) {
    if (result.some(other => sameStory(item, other))) continue;
    result.push(item);
    if (result.length === 24) break;
  }
  return result;
}
