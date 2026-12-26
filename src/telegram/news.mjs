const date = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Europe/Moscow',
});
const escape = s =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const topics = [
  [/суд |банкрот|процедур.{0,6}наблюдени/i, '⚖️'],
  [/дефолт|наблюдени|санаци|реструктуризац|моратор|замороз|отложен/i, '🧯'],
  [/дивиденд|купон|реестр акционер/i, '💸'],
  [/ставк|инфляц|цб рф|банк россии/i, '🏦'],
  [/прибыл|выручк|отч[её]т|мсфо|рсбу|ebitda/i, '🧾'],
  [/прода[жтлс]|покупк|сделк|приобр|поглощен|слияни/i, '🤝'],
  [/нефт|brent|опек|газов|газпром/i, '🛢'],
  [/приостанов|остановк.{0,12}торг|санкци|ограничен/i, '🚧'],
  [/доллар|юан|валют|курс рубл/i, '💱'],
  [/росли|вырос|подорожа|поднял/i, '📈'],
  [/упал|падени|снизил|подешев/i, '📉'],
];

function story({ title, url, source, time, why }, iconFor) {
  const icon = topics.find(([pattern]) => pattern.test(title))?.[1] ?? '🗞';
  const [main, sub] = title.split(' // ');
  const headline = sub && main.length < 36 && sub.length > main.length ? sub : main;
  const link = '<a href="' + escape(url) + '"><b>' + escape(headline) + '</b></a>';
  const byline = '<i>' + escape(source) + ' · ' + date.format(time) + '</i>';
  const detail = why ? '<blockquote expandable>' + escape(why) + '</blockquote>' : '';
  return [iconFor(icon) + ' ' + link, byline, detail].filter(Boolean).join('\n');
}

export function newsView({ items }, iconFor = icon => icon) {
  const lines = [iconFor('🦆') + ' <b>Чё по рынку за сутки?</b>', ...items.map(item => story(item, iconFor))];
  if (!items.length) lines.push('За сутки важных новостей не нашлось.');
  if (items.some(i => i.why)) lines.push('<i>Аннотации · Хомяк (ИИ)</i>');
  return {
    text: lines.join('\n\n'),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  };
}
